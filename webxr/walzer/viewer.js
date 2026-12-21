import * as THREE from '../vendor/three.module.js';
import { analyseClip, sampleClip, orbitDistance, clamp } from './viewer-math.js';
import { VRReturn } from './capture.js';

const rad = Math.PI / 180;
const up = new THREE.Vector3(0,1,0);
const scale = Float32Array.from({ length:34 }, (_,j) =>
  j===28 ? 1.58 : [17,18,19,20,21,29,26].includes(j) ? 1.36 : [6,7,8,14,15,16].includes(j) ? 1.85 : 1);

function boneGeometry() {
  const pos = [];
  const ring = [[1,.34,0],[0,.34,1],[-1,.34,0],[0,.34,-1]];
  for (let j=0; j<4; j++) {
    const a=ring[j], b=ring[(j+1)%4];
    pos.push(0,0,0,...a,...b, 0,1,0,...b,...a);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(pos,3));
  geo.computeVertexNormals();
  return geo;
}

function shadows() {
  const n=64, data=new Uint8Array(4*n*n);
  for (let y=0;y<n;y++) for (let x=0;x<n;x++) {
    const d=((x+.5)/n-.5)**2+((y+.5)/n-.5)**2;
    data[4*(y*n+x)+3] = 255*Math.exp(-21*d);
  }
  const texture=new THREE.DataTexture(data,n,n);
  texture.magFilter=texture.minFilter=THREE.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}

class Dancer {
  constructor(stage,geo,shadow,blue) {
    this.xyz = new Float32Array(34*3);
    const mat=new THREE.MeshPhongMaterial({
      color:blue ? 0x349dff : 0xfc385a,
      emissive:blue ? 0x092e58 : 0x63071a,
      specular:blue ? 0x82c1f3 : 0xff9aab, shininess:19
    });
    this.bones = new THREE.InstancedMesh(geo,mat,33);
    this.bones.frustumCulled=false;
    this.bones.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    stage.add(this.bones);
    this.shade=Array.from({length:3},(_,j)=>{
      const m = new THREE.MeshBasicMaterial({map:shadow,transparent:true,depthWrite:false});
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1,1),m);
      mesh.rotation.x=-Math.PI/2;
      if (j===0) mesh.scale.set(2.2,1.8,1);
      else mesh.scale.set(.64,.64,1);
      stage.add(mesh);
      return mesh;
    });
    this.tangent=Array.from({length:34},()=>new THREE.Vector3(1,0,0));
    this.origin=new THREE.Vector3();
    this.dir=new THREE.Vector3();
    this.z=new THREE.Vector3();
    this.size=new THREE.Vector3();
    this.matrix=new THREE.Matrix4();
  }

  update(parents) {
    const {xyz,dir,origin,z,size,matrix,bones}=this;
    let count=0;
    for (let i=1;i<34;i++) {
      origin.fromArray(xyz,parents[i]*3);
      dir.fromArray(xyz,i*3).sub(origin);
      const len=dir.length();
      if (len < .002) continue;
      dir.multiplyScalar(1/len);
      // Parallel transport keeps the cross section stable as a limb passes vertical.
      const x=this.tangent[i];
      x.addScaledVector(dir,-x.dot(dir));
      if (x.lengthSq()<1e-6) {
        if (Math.abs(dir.y)<.9) x.crossVectors(up,dir);
        else x.set(dir.y,-dir.x,0);
      }
      x.normalize();
      z.crossVectors(x,dir);
      const r=scale[i]*clamp(.088*len,.006,.036);
      matrix.makeBasis(x,dir,z).scale(size.set(r,len,r)).setPosition(origin);
      bones.setMatrixAt(count++,matrix);
    }
    bones.count=count;
    bones.instanceMatrix.needsUpdate=true;
    for (let j=0;j<3;j++) {
      const o=j*24, shade=this.shade[j];
      shade.position.fromArray(xyz,o);
      if (j>0) shade.position.lerp(origin.fromArray(xyz,o-9),.48);
      shade.material.opacity=j===0 ? .27 : .59*Math.exp(-Math.max(0,shade.position.y-.065)*11);
      shade.position.y=.003;
    }
  }
}

function environment(scene) {
  scene.background=new THREE.Color(0x232530);
  scene.add(new THREE.HemisphereLight(0xfffaff,0x776a88,1.12));
  const key=new THREE.DirectionalLight(0xfffaff,2.4);
  key.position.set(-3,6,5);
  const rim=new THREE.DirectionalLight(0xb3d6ff,1.4);
  rim.position.set(4,4,-3);
  scene.add(key,rim);
  // A half-metre floor grid with analytic line filtering. No texture downloads.
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(220,220),new THREE.ShaderMaterial({
    vertexShader:`
      varying vec3 world;
      void main(){
        vec4 p=modelMatrix*vec4(position,1.);
        world=p.xyz;
        gl_Position=projectionMatrix*viewMatrix*p;
      }`,
    fragmentShader:`
      varying vec3 world;
      float grid(vec2 p) {
        vec2 g=abs(fract(p-.5)-.5)/max(fwidth(p),vec2(.0001));
        return 1.-smoothstep(.0,.85,min(g.x,g.y));
      }
      void main() {
        float dist=length(world.xz-cameraPosition.xz);
        float lines=grid(world.xz)*.013+grid(world.xz*2.)*.006;
        float falloff=1.-smoothstep(3.,16.,dist);
        gl_FragColor=vec4(vec3(.0168,.0185,.0296)+falloff*(.009+lines),1.);
        #include <colorspace_fragment>
      }`
  }));
  floor.rotation.x=-Math.PI/2;
  scene.add(floor);
}

export class Viewer {
  constructor(canvas,onState=()=>{}) {
    this.canvas=canvas;
    this.onState=onState;
    this.disposed=false;
    this.time=0; this.speed=1; this.playing=false;
    this.yaw=0; this.pitch=.14; this.zoom=1;
    this.previous=null; this.lastState=-1e9;
    this.dirty=true;
    this.scene=new THREE.Scene();
    this.camera=new THREE.PerspectiveCamera(29,1,.04,150);
    this.center=new THREE.Vector3();
    this.renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:false});
    this.renderer.xr.enabled=true;
    this.renderer.xr.setReferenceSpaceType('local-floor');
    this.renderer.xr.setFramebufferScaleFactor(.88);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,1.8));
    environment(this.scene);
    this.stage=new THREE.Group();
    this.stage.visible=false;
    this.scene.add(this.stage);
    const geometry=boneGeometry();
    this.shadow=shadows();
    this.leader=new Dancer(this.stage,geometry,this.shadow,true);
    this.follower=new Dancer(this.stage,geometry,this.shadow,false);
    this.resize=()=>{
      if (this.session || this.disposed) return;
      const w=canvas.clientWidth, h=canvas.clientHeight;
      if (!w || !h) return;
      this.renderer.setSize(w,h,false);
      this.camera.aspect=w/h;
      this.camera.updateProjectionMatrix();
      this.dirty=true;
    };
    this.observer=new ResizeObserver(this.resize);
    this.observer.observe(canvas);
    this.resize();
    this.installOrbit();
    this.renderer.setAnimationLoop((now,frame)=>this.frame(now,frame));
  }

  load(clip) {
    const bounds=analyseClip(clip);
    this.clip=clip; this.bounds=bounds;
    this.time=0; this.previous=null; this.playing=true;
    this.yaw=0; this.pitch=.14; this.zoom=1; this.speed=1;
    this.stage.visible=true;
    this.anchor=null;
    this.changed();
  }
  play(value) {
    this.playing=!!value && !!this.clip;
    if (this.playing && this.time>=this.bounds.duration) this.time=0;
    this.previous=null;
    this.changed();
  }
  seek(seconds) {
    if (!this.clip || !Number.isFinite(seconds)) return;
    this.time=clamp(seconds,0,this.bounds.duration);
    this.changed();
  }
  rate(value) {
    if (!Number.isFinite(value)) return;
    this.speed=clamp(value,.1,2);
    this.changed();
  }
  angle(degrees) {
    if (!Number.isFinite(degrees)) return;
    this.yaw=(degrees%360)*rad;
    this.changed();
  }
  changed() {
    this.dirty=true;
    this.onState({ playing:this.playing, time:this.time, duration:this.bounds?.duration || 0,
      rate:this.speed, vr:!!this.session, angle:this.yaw/rad });
  }

  installOrbit() {
    const canvas=this.canvas, points=new Map();
    this.abort=new AbortController();
    this.oldTouch=canvas.style.touchAction;
    canvas.style.touchAction='none';
    const on=(name,fn)=>canvas.addEventListener(name,fn,{signal:this.abort.signal,passive:false});
    const separation=()=>{
      const [a,b]=points.values();
      return Math.max(1,Math.hypot(a.x-b.x,a.y-b.y));
    };
    on('pointerdown',e=>{
      if (this.session || e.button!==0) return;
      canvas.setPointerCapture(e.pointerId);
      points.set(e.pointerId,{x:e.clientX,y:e.clientY});
    });
    on('pointermove',e=>{
      const p=points.get(e.pointerId);
      if (!p || this.session) return;
      const d=points.size===2 ? separation() : 0;
      const dx=e.clientX-p.x, dy=e.clientY-p.y;
      p.x=e.clientX; p.y=e.clientY;
      if (d) this.zoom=clamp(this.zoom*d/separation(),.45,2.2);
      else if (points.size===1) {
        this.pitch=clamp(this.pitch+dy*.006,.01,1.35);
        this.yaw-=dx*.009;
      }
      this.changed();
    });
    for (const name of ['pointerup','pointercancel','lostpointercapture']) on(name,e=>points.delete(e.pointerId));
    on('wheel',e=>{
      if (this.session || !this.clip) return;
      e.preventDefault();
      this.zoom=clamp(this.zoom*Math.exp(clamp(e.deltaY,-180,180)*.0015),.45,2.2);
      this.dirty=true;
    });
  }

  async enterVR() {
    if (!this.clip || !navigator.xr || this.disposed) throw new Error('Zuerst eine Bewegung im Quest Browser öffnen.');
    if (this.session || this.opening) return;
    this.opening=true;
    let session;
    try {
      session=await navigator.xr.requestSession('immersive-vr',{requiredFeatures:['local-floor']});
      if (this.disposed) { await session.end(); return; }
      this.session=session; this.anchor=null;
      this.navigation=new VRReturn(session,()=>session.end());
      if (!this.returnHint) {
        const label=document.createElement('canvas');
        label.width=1024;
        label.height=112;
        const map=new THREE.CanvasTexture(label);
        map.colorSpace=THREE.SRGBColorSpace;
        map.generateMipmaps=false;
        map.minFilter=THREE.LinearFilter;
        this.returnHint=new THREE.Mesh(new THREE.PlaneGeometry(1.72,.188),
          new THREE.MeshBasicMaterial({map,transparent:true,depthTest:false,depthWrite:false,toneMapped:false}));
        this.returnHint.renderOrder=10;
        this.returnHint.frustumCulled=false;
        this.scene.add(this.returnHint);
      }
      this.returnHint.visible=false;
      this.hintKey=-1;
      // Only a completed tap toggles playback. A long hold returns without
      // advancing a paused clip or changing the user's playback settings.
      session.addEventListener('select',()=>{
        if (this.session===session && !this.navigation.done) this.play(!this.playing);
      });
      session.addEventListener('squeezestart',()=>this.rate(this.speed<1 ? 1 : .5));
      session.addEventListener('visibilitychange',()=>{ this.previous=null; });
      session.addEventListener('end',()=>{
        this.session=null; this.previous=null; this.anchor=null;
        this.navigation=null;
        this.returnHint.visible=false;
        if (this.disposed) return;
        this.stage.position.set(0,0,0);
        this.stage.rotation.y=0;
        this.camera.fov=29;
        // Let Three restore the ordinary render target before resizing.
        queueMicrotask(this.resize);
        this.changed();
      },{once:true});
      await this.renderer.xr.setSession(session);
      this.previous=null;
      this.changed();
    } catch (error) {
      if (session) await session.end().catch(()=>{});
      throw error;
    } finally { this.opening=false; }
  }

  placeInRoom(frame,dt) {
    if (this.navigation.update()) return false;
    const space=this.renderer.xr.getReferenceSpace();
    const pose=frame.getViewerPose(space);
    if (!pose) return false;
    const hint=this.returnHint;
    if (this.hintKey!==this.navigation.key) {
      const map=hint.material.map;
      const ctx=map.image.getContext('2d');
      ctx.clearRect(0,0,1024,112);
      this.navigation.draw(ctx);
      map.needsUpdate=true;
      this.hintKey=this.navigation.key;
    }
    hint.quaternion.copy(pose.transform.orientation);
    hint.position.set(0,.68,-2).applyQuaternion(hint.quaternion).add(pose.transform.position);
    hint.visible=true;
    if (!this.anchor) {
      const p=pose.transform.position;
      const d=new THREE.Vector3(0,0,-1).applyQuaternion(pose.transform.orientation);
      const heading=Math.atan2(-d.x,-d.z);
      const distance=Math.max(2.7,this.bounds.radius*1.65+.95);
      this.anchor={heading,x:p.x-distance*Math.sin(heading),z:p.z-distance*Math.cos(heading)};
      space.addEventListener('reset',()=>{this.anchor=null;},{once:true});
    }
    for (const input of this.session.inputSources) {
      const axes=input.gamepad?.axes;
      if (!axes || axes.length<2) continue;
      const stick=axes[axes.length>=4 ? 2 : 0];
      if (Math.abs(stick)>.2) {
        this.yaw-=Math.sign(stick)*(Math.abs(stick)-.2)*dt*1.45;
        break;
      }
    }
    // Rotate the stage around its fixed footprint. The VR camera stays at the headset.
    const a=this.anchor, b=this.bounds, yaw=a.heading-this.yaw;
    const c=Math.cos(yaw), s=Math.sin(yaw);
    this.stage.rotation.y=yaw;
    this.stage.position.set(a.x-c*b.cx-s*b.cz,0,a.z+s*b.cx-c*b.cz);
    return true;
  }

  frame(now,frame) {
    if (this.disposed || !this.clip) return;
    if (this.session && (!frame || this.session.visibilityState==='hidden')) return;
    const dt=this.previous==null ? 0 : clamp((now-this.previous)/1000,0,.1);
    this.previous=now;
    if (this.session) {
      if (!this.placeInRoom(frame,dt)) return;
    } else if (!this.dirty && !this.playing) return;
    if (this.playing) this.time=(this.time+dt*this.speed)%this.bounds.duration;
    const b=this.bounds;
    const pos=sampleClip(this.clip,this.time,this.leader.xyz,this.follower.xyz);
    this.leader.update(this.clip.parents); this.follower.update(this.clip.parents);
    if (!this.session) {
      const i=Math.floor(pos), j=Math.min(i+1,this.clip.leader.length-1), f=pos-i;
      this.center.set(
        b.focus[2*i]*(1-f)+b.focus[2*j]*f, b.cy,
        b.focus[2*i+1]*(1-f)+b.focus[2*j+1]*f);
      const r=orbitDistance(b,this.pitch,this.camera.aspect,this.camera.fov*rad)*this.zoom;
      const xz=r*Math.cos(this.pitch);
      this.camera.position.set(Math.sin(this.yaw)*xz,r*Math.sin(this.pitch),Math.cos(this.yaw)*xz).add(this.center);
      this.camera.lookAt(this.center);
    }
    this.renderer.render(this.scene,this.camera);
    if (now-this.lastState>=50 && (this.playing || this.session)) {
      this.lastState=now; this.changed();
    }
    this.dirty=false;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed=true;
    this.abort.abort();
    this.canvas.style.touchAction=this.oldTouch;
    this.observer.disconnect();
    this.renderer.setAnimationLoop(null);
    const release=()=>{
      this.scene.traverse(o=>{
        if (o.isInstancedMesh) o.dispose();
        o.geometry?.dispose(); o.material?.dispose();
      });
      this.shadow.dispose();
      this.returnHint?.material.map.dispose();
      this.renderer.dispose();
    };
    if (this.session) this.session.end().catch(()=>{}).finally(release);
    else release();
  }
}
