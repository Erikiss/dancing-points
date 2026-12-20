import { drawPartner } from './partner.js';

// One explicitly selected recording, over the USB loopback route only. Keep the
// local recording running even if the Unity session or the link goes away.
export class LiveLink {
  constructor() {
    this.status = 'Verbindung zu Unity …';
    this.connected = false;
    this.pending = [];
    this.pose = null;
    this.closed = false;
    this.latest = null;
    this.disabled = false;
    try {
      if (!['localhost', '127.0.0.1'].includes(location.hostname) ||
          location.port !== '8765' || location.protocol !== 'http:') {
        return this.fail('Live nur über lokalen USB-Link');
      }
      const ws = this.ws = new WebSocket('ws://' + location.host + '/live');
      ws.onclose = e => this.fail(e.reason || 'Unity getrennt · Aufnahme läuft');
      ws.onerror = () => this.fail('USB-Link prüfen · Aufnahme läuft');
      ws.onmessage = ({ data }) => {
        if (this.closed) return;
        try {
          const value = JSON.parse(data);
          if (value.ready === true) {
            this.ready = true;
            this.status = 'Unity verbunden';
            for (const packet of this.pending) ws.send(packet);
            this.pending.length = 0;
            return;
          }
          if (!Number.isFinite(value.t) || !Array.isArray(value.xyz) || !Array.isArray(value.parents)) {
            return this.fail('Unity-Daten fehlerhaft');
          }
          if (this.pose && value.t <= this.pose.t) return;
          this.pose = value;
          this.receivedAt = performance.now();
        } catch {
          this.fail('Live unterbrochen · Aufnahme läuft');
        }
      };
    } catch {
      this.fail('Verbindung fehlgeschlagen');
    }
  }

  push(frame) {
    if (this.closed) return;
    this.latest = frame.t;
    // Do not skip input frames. Stop the live stream on backpressure instead
    // of corrupting the time axis or replaying a growing delay.
    if (this.pending.length >= 24 || this.ws.bufferedAmount > 8192) {
      return this.fail('USB-Link zu langsam');
    }
    const packet = JSON.stringify(frame);
    try {
      if (this.ready) this.ws.send(packet);
      else this.pending.push(packet);
    } catch {
      this.fail('Unity getrennt · Aufnahme läuft');
    }
  }

  currentPose() {
    if (this.closed || !this.ready) return null;
    if (this.latest === null) {
      this.connected = true;
      return null;
    }
    this.connected = !!this.pose && performance.now() - this.receivedAt <= 250 &&
      this.latest - this.pose.t <= .25;
    this.status = this.connected ? 'Unity verbunden' :
      this.latest > 1 ? 'Kein aktuelles Partnerbild' : 'Warte auf Partnerbild …';
    return this.connected ? this.pose : null;
  }

  draw(gl, frame, referenceSpace, viewerPose) {
    if (this.disabled) return;
    try {
      drawPartner(gl, frame, referenceSpace, viewerPose, this.currentPose());
    } catch (error) {
      console.warn('Partnerdarstellung ausgefallen', error);
      this.disabled = true;
      this.fail('Darstellung fehlgeschlagen');
    }
  }

  fail(message) {
    if (!this.closed) this.status = message;
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    this.pose = null;
    this.pending.length = 0;
    this.ws?.close();
  }
}
