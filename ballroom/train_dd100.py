"""Train a small *offline* three-point Waltz regressor on Duolando DD100.

This is an independent baseline, not a reconstruction of the paper's network.
Only numeric joint files are read. The resulting package contains private data.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import struct
import zipfile

import numpy as np
import torch
from torch import nn

# These takes have male _00, unlike the usual naming convention. Confirmed
# using the original SMPL-X metadata and the side of the joined hands.
REVERSED = {'006_000', '007_000', '007_001', '008_000', '010_000'}
N_TRAIN, N_TEST = 13, 3
FPS = 30
OFFSETS = np.arange(-36,37,3)
PARENTS = [-1,0,0,0,1,2,3,4,5,6,7,8,9,9,9,12,13,14,16,17,18,19]
HEIGHT = 1.61
TAG = 'DPDD1001'
REF_ID = 'Waltz_005_002'
REF_START = 300
REF_COUNT = 420

def require(ok, message):
    if not ok:
        raise ValueError(message)

def sha(x):
    return hashlib.sha256(x).hexdigest()

def load_pairs(root):
    pairs = {'train':{}, 'test':{}}
    z = zipfile.ZipFile(root) if root.is_file() else None
    try:
        if z:
            names = [e.filename for e in z.infolist() if '/pos3d/' in '/'+e.filename and e.file_size < 50000000]
        else:
            names = [str(x) for x in root.glob('*/Waltz_*.npy')]
        entries = {}
        for name in sorted(names):
            p = Path(name)
            subset = p.parent.name
            if subset not in pairs or not p.name.startswith('Waltz_') or p.suffix != '.npy':
                continue
            _,number,take,person = p.stem.split('_')
            require(subset == ('test' if int(number)%5==0 else 'train'), 'Unexpected split')
            require(person in ('00','01'), 'Unknown role')
            role = 0 if (person=='00') == (number+'_'+take in REVERSED) else 1
            key = (subset,p.stem[:-3],role)
            require(key not in entries, 'Duplicate take')
            entries[key] = name
        for subset,k,role in entries:
            if role: continue
            bodies = []
            for j in (0,1):
                name = entries[(subset,k,j)]
                x = np.load(io.BytesIO(z.read(name)) if z else name,allow_pickle=False)
                require(x.ndim in (2,3) and np.prod(x.shape[1:])==165 and 60<=len(x)<10000, 'Invalid joint shape')
                bodies.append(x.reshape(-1,55,3)[:,:22].astype(np.float32))
            y = np.stack(bodies,1)
            require(np.isfinite(y).all() and np.max(np.abs(y))<100, 'Invalid coordinates')
            require(np.mean(np.linalg.norm(y[:,0,20]-y[:,1,21],axis=-1)) <
                    np.mean(np.linalg.norm(y[:,0,21]-y[:,1,20],axis=-1)), 'Check leader and follower')
            pairs[subset][k] = y
    finally:
        if z: z.close()
    require([len(v) for v in pairs.values()]==[N_TRAIN,N_TEST], 'Expected the complete Waltz split')
    return pairs

def prepare(data, tempo=1.0):
    # X,Y horizontal, Z up. Canonical heading follows the line between
    # wrists. No unavailable head orientation or follower input is assumed.
    if tempo!=1:
        t = np.arange(0,len(data)-1,tempo)
        i = t.astype(int)
        data = data[i]+(t-i)[:,None,None,None].astype('f')*(data[i+1]-data[i])
    scale = HEIGHT / np.median(data[:,0,15,2])
    pose = data*scale
    sensors = pose[:,0,[15,20,21]]
    origin = sensors[:,0].copy()
    origin[:,2] = 0
    side = sensors[:,2,:2]-sensors[:,1,:2]
    side /= np.maximum(np.linalg.norm(side,axis=1,keepdims=True),.0001)
    rot = np.zeros((len(data),3,3),np.float32)
    rot[:,0,0] = rot[:,1,1] = side[:,0]
    rot[:,1,0] = side[:,1]
    rot[:,0,1] = -side[:,1]
    rot[:,2,2] = 1
    idx = np.clip(np.arange(len(data))[:,None]+OFFSETS,0,len(data)-1)
    features = (sensors[idx].reshape(len(data),-1,3)-origin[:,None]) @ rot
    outputs = (pose.reshape(len(data),-1,3)-origin[:,None]) @ rot
    return features.reshape(len(data),-1),outputs.reshape(len(data),-1),origin,rot,float(scale)

class PairNet(nn.Module):
    def __init__(self,x,y):
        super().__init__()
        self.register_buffer('mean',x.mean(0))
        self.register_buffer('std',x.std(0).clamp(min=.055))
        self.register_buffer('base',y.mean(0))
        self.register_buffer('unit',y.std(0).clamp(min=.065))
        self.hidden = nn.Sequential(
            nn.Linear(x.shape[1],384), nn.SiLU(),
            nn.Linear(384,384), nn.SiLU(), nn.Dropout(.12),
            nn.Linear(384,384), nn.SiLU(),
            nn.Linear(384,256), nn.SiLU(),
            nn.Linear(256,132))
    def forward(self,x):
        z = ((x-self.mean)/self.std).clamp(-4,4)
        return self.base+self.unit*self.hidden(z)

def fit(train,epochs,seed):
    torch.manual_seed(seed)
    arrays = [prepare(v,t) for v in train.values() for t in (1.,.92,1.08)]
    x,y = (torch.from_numpy(np.concatenate([row[j] for row in arrays])) for j in (0,1))
    net = PairNet(x,y)
    opt = torch.optim.AdamW(net.parameters(),lr=.002,weight_decay=.005)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt,epochs,eta_min=.00008)
    parents = torch.tensor(PARENTS[1:])
    def bones(p):
        p = p.view(-1,2,22,3)
        return torch.linalg.vector_norm(p[:,:,1:]-p[:,:,parents],dim=-1)
    lens = bones(y)
    for epoch in range(epochs):
        total = 0.
        for idx in torch.randperm(len(x)).split(512):
            a,b = x[idx],y[idx]
            # Constant headset/grip offsets per window plus sensor jitter.
            shift = torch.randn(len(idx),1,9)*.018
            shift[:,:,:2] = 0
            shift[:,:,2] *= .55
            a = a+(shift+torch.randn(len(idx),len(OFFSETS),9)*.003).flatten(1)
            pred = net(a)
            loss = ((pred-b).square()/(net.unit*.10)).mean()+12*(bones(pred)-lens[idx]).abs().mean()
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
            total += loss.item()*len(idx)
        sched.step()
        if epoch==0 or (epoch+1)%5==0 or epoch+1==epochs:
            print('Epoch',epoch+1,'loss',round(total/len(x),5),flush=True)
    return net.eval(),lens.mean(0).tolist()

@torch.no_grad()
def evaluate(net,test):
    rows = []
    for name,p in test.items():
        x,y,_,_,scale = prepare(p)
        outputs = net(torch.from_numpy(x)).numpy()
        def error(q):
            d = np.linalg.norm((q-y).reshape(-1,2,22,3),axis=-1)*100/scale
            return {'leader':round(float(d[:,0].mean()),2),'follower':round(float(d[:,1].mean()),2),
                    'feet':round(float(d[:,:,[7,8,10,11]].mean()),2)}
        # Mean training posture transported by the same measured head and wrist axes.
        rows.append(dict(id=name,frames=len(x),raw_cm=error(outputs),mean_pose_cm=error(net.base.numpy())))
    return rows

def package_bytes(weights,lens,ref,comparison):
    def motion_bytes(sequence,start,count):
        data = sequence[start:start+count].copy()
        require(len(data)==count,'Truncated DD100 clip')
        data[:,:,:,:2] -= data[0,0,15,:2].copy()
        return data.astype('<f4').tobytes()
    motion = motion_bytes(ref, REF_START, REF_COUNT)
    video = motion_bytes(comparison, 885, 405)
    def entry(data): return {'bytes':len(data),'sha256':sha(data)}
    h = dict(format=TAG,style='Waltz',version=1,fps=FPS,id=REF_ID,start=REF_START,frames=REF_COUNT,
             network=entry(weights),reference=entry(motion),bones=lens,source='Duolando DD100 pos3d',
             video=dict(id='Waltz_002_008',start=885,frames=405,**entry(video)),
             license=Path(__file__).with_name('DD100-LICENSE.txt').read_text(encoding='utf-8'))
    h = json.dumps(h,separators=(',',':'),allow_nan=False).encode()
    return TAG.encode()+struct.pack('<I',len(h))+h+weights+motion+video

def write_pack(out,net,lens,pairs):
    # Dynamic, batched inference. Exports plain linear, arithmetic and SiLU ops.
    buf = io.BytesIO()
    torch.onnx.export(net,torch.zeros(2,225),buf,dynamo=False,opset_version=17,
                      input_names=['sensors'],output_names=['pair'],
                      dynamic_axes={'sensors':{0:'frames'},'pair':{0:'frames'}})
    out.write_bytes(package_bytes(buf.getvalue(),lens,pairs['test'][REF_ID],pairs['train']['Waltz_002_008']))
    out.chmod(0o600)
    print(out.name,out.stat().st_size,sha(out.read_bytes()))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path,help='Duolando data__lazy.zip or pos3d directory')
    parser.add_argument('output',type=Path)
    parser.add_argument('--epochs',type=int,default=45)
    parser.add_argument('--threads',type=int,default=4)
    args = parser.parse_args()
    require(args.epochs>0,'Choose a positive number of epochs')
    torch.set_num_threads(args.threads)
    pairs = load_pairs(args.source)
    print({k:sum(len(seq) for seq in v.values()) for k,v in pairs.items()},flush=True)
    net,lens = fit(pairs['train'],args.epochs,4105)
    metrics = evaluate(net,pairs['test'])
    print(json.dumps(metrics),flush=True)
    write_pack(args.output,net,lens,pairs)

if __name__=='__main__':
    main()
