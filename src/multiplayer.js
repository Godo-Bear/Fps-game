import * as THREE from 'three';
import { GUN_LADDERS, INFECTED, MAPS, MODES, MODE_SETTINGS, MP_MAPS, FLAG_BASES, POINT, SURVIVORS, cleanSettings, limitFor, makeRoomCode } from '../shared/modes.js';
import { GUNS, buildGun } from './guns.js';
import { heightAt } from './terrain.js';
import { Wolf } from './pet.js';
import { buildCharacter, buildModelCharacter, loadCharacterModel, poseCharacter } from './character.js';
import { buildTank } from './tank.js';
import { TANK_FLAG } from '../shared/gear.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const TEAM_COLOR = { red: 0xc0392b, blue: 0x2f6fd0 };
const ZOMBIE_GREEN = 0x5d8a2e; // infection: zombie players
const TEAM_CSS = { red: '#ff5d4d', blue: '#5ea2ff' };
export const FLAG_BITS = { crouch: 1, aim: 2, climb: 4, slide: 8 };

// Name tags over other players: small, the same size at any distance, green for teammates and red for
// enemies. Teammates show through walls; enemies only when you can actually see them.
function tagSprite(text, ally) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 104;
  const g = c.getContext('2d');
  const label = `${ally ? '▲' : '◆'} ${text}`;
  // long names: shrink the letters so the whole name fits
  let size = 54;
  g.font = `bold ${size}px Rajdhani, sans-serif`;
  while (size > 22 && g.measureText(label).width > 456) g.font = `bold ${(size -= 2)}px Rajdhani, sans-serif`;
  const w = Math.min(500, g.measureText(label).width + 44);
  const x = (512 - w) / 2;
  g.fillStyle = 'rgba(8, 10, 14, 0.62)';
  g.beginPath();
  g.roundRect(x, 10, w, 76, 16);
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = ally ? '#5dff8a' : '#ff4d4d';
  g.stroke();
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(0,0,0,0.9)';
  g.strokeText(label, 256, 50);
  g.fillStyle = ally ? '#c9ffd8' : '#ffd0cc';
  g.fillText(label, 256, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  // sizeAttenuation off: the same size on screen near or far
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: !!ally ? false : true, transparent: true, sizeAttenuation: false }));
  s.scale.set(0.24, 0.0486, 1); // 60% of the old size (the owner asked for smaller tags)
  s.renderOrder = 6;
  s.userData.ally = !!ally;
  return s;
}

function nameSprite(text, color) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 48;
  const g = c.getContext('2d');
  g.font = 'bold 28px Rajdhani, sans-serif';
  g.textAlign = 'center';
  g.lineWidth = 5;
  g.strokeStyle = 'rgba(0,0,0,0.8)';
  g.strokeText(text, 128, 34);
  g.fillStyle = color;
  g.fillText(text, 128, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(1.6, 0.3, 1);
  s.renderOrder = 5;
  return s;
}

// Another player's soldier in the world.
// where a 3D character holds their gun (character space: +z forward, +x their left): the pivot is at the
// right shoulder joint (x, y are only used before the character has a shoulder bone). The guns are made for
// first person, so they're shrunk to fit the body (`scale`); the gun sits just below and outside the shoulder,
// its back end `chest` in front of it: tucked against the chest, never through it
const AIM = { x: -0.16, y: 1.36, gx: -0.05, gy: -0.12, chest: 0.02, scale: 0.72 };
const _grip = new THREE.Vector3();
const _fore = new THREE.Vector3();
export class Avatar {
  constructor(info, teamColor, teamVest = false) {
    this.id = info.id;
    this.info = info;
    this.root = new THREE.Group();
    this.parts = [];
    // their character (src/character.js): their own look, with a team-coloured vest in team modes
    const ch = buildCharacter(info.look || null, {
      vest: teamVest ? teamColor : null,
      part: (m, kind) => {
        m.userData.player = this.id;
        m.userData.kind = kind;
        this.parts.push(m);
      },
    });
    this.mats = ch.mats;
    this.teamColor = teamVest ? teamColor : null;
    this.body = ch.body;
    this.root.add(ch.root);
    this.blocks = ch.root;
    // a 3D character: shown over the blocks, which stay (invisible) so hits and headshots work the same
    const look = info.look || null; // the room only sends it when characters are shown (event matches, or after the launch)
    if (look?.model && look.model !== 'blocky') loadCharacterModel(look.model).then(() => this._useModel(look));
    [this.legL, this.legR] = ch.legs;
    this.upper = ch.upper;
    this.head = ch.head;
    this.armR = ch.armR;
    this.armL = ch.armL;
    this.gunHolder = new THREE.Group();
    this.gunHolder.position.set(0.12, 0.5, 0.35);
    this.gunHolder.rotation.y = Math.PI;
    this.upper.add(this.gunHolder);
    this.label = tagSprite(info.name, false);
    this.label.position.y = 2.35;
    this.root.add(this.label);
    this.gunId = null;
    this.pos = new THREE.Vector3();
    this.target = new THREE.Vector3();
    this.yaw = 0;
    this.targetYaw = 0;
    this.pitch = 0;
    this.phase = 0;
    this.alive = true;
    this.deadT = 0;
    this.lastShot = -99;
    this.fresh = true;
  }

  _useModel(look) {
    if (this.gone) return;
    const m = buildModelCharacter(look);
    if (!m) return;
    this.model = m;
    if (this.teamColor !== null) {
      // a 3D character has no vest: a ring in their team colour round their feet instead
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.55, 28), new THREE.MeshBasicMaterial({ color: this.teamColor, transparent: true, opacity: 0.75, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.04;
      m.root.add(ring);
      m.mats.push(ring.material);
    }
    this.blocks.traverse((o) => {
      if (o.isMesh) o.visible = false;
    });
    this.gunHolder.traverse((o) => {
      if (o.isMesh) o.visible = true; // their gun stays
    });
    // held up at the chest in both hands (their right hand on the grip, the left under the barrel),
    // turning up and down with where they look
    this.aimPivot = new THREE.Group();
    this.aimPivot.position.set(AIM.x, AIM.y, 0);
    this.root.add(this.aimPivot);
    this.aimPivot.add(this.gunHolder);
    this.gunHolder.position.set(AIM.gx, AIM.gy, AIM.chest);
    this.gunHolder.rotation.set(0, Math.PI, 0);
    this.gunHolder.scale.setScalar(AIM.scale);
    this.root.add(m.root);
  }

  setGun(id) {
    if (this.gunId === id || !GUNS[id]) return;
    this.gunId = id;
    this.gunHolder.clear();
    const g = buildGun(id).group;
    g.traverse((o) => {
      if (o.isMesh) o.castShadow = true;
    });
    // how far the gun reaches back behind its grip (it points down -z), so a 3D character can hold it with the
    // stock against their shoulder instead of through their chest
    g.updateMatrixWorld(true);
    this.gunBack = Math.max(0, new THREE.Box3().setFromObject(g, true).max.z);
    this.gunHolder.add(g);
  }

  update(dt, flags) {
    // in a tank: show the tank instead of them (their hidden body still takes the hits)
    const inTank = !!(flags & TANK_FLAG) && this.alive;
    if (inTank && !this.tank) {
      this.tank = buildTank(); // faces +z like the character, so it points the way they look
      this.root.add(this.tank);
    } else if (!inTank && this.tank) {
      this.root.remove(this.tank);
      this.tank = null;
    }
    this.body.visible = !inTank;
    if (this.model) this.model.root.visible = !inTank;
    if (this.bubble) {
      this.bubbleT -= dt;
      this.bubble.material.opacity = Math.min(1, this.bubbleT * 2);
      if (this.bubbleT <= 0) {
        this.root.remove(this.bubble);
        this.bubble.material.map.dispose();
        this.bubble.material.dispose();
        this.bubble = null;
      }
    }
    if (this.fresh) {
      this.pos.copy(this.target);
      this.yaw = this.targetYaw;
      this.fresh = false;
    }
    const before = this.pos.clone();
    this.pos.lerp(this.target, Math.min(1, dt * 14));
    let d = this.targetYaw - this.yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.yaw += d * Math.min(1, dt * 14);
    this.root.position.copy(this.pos);
    // our yaw convention looks down -z; the model faces +z
    this.root.rotation.y = this.yaw + Math.PI;
    const speed = before.distanceTo(this.pos) / Math.max(dt, 1e-3);
    if (this.model) this._animate(dt, flags, speed, before);
    if (this.alive) {
      this.body.rotation.x = 0;
      this.phase += dt * speed * 2.2;
      const sw = speed > 0.5 ? Math.sin(this.phase) : 0;
      const crouch = flags & (FLAG_BITS.crouch | FLAG_BITS.slide);
      this.legL.rotation.x = sw * 0.6 + (crouch ? -0.9 : 0);
      this.legR.rotation.x = -sw * 0.6 + (crouch ? -0.3 : 0);
      this.body.position.y = crouch ? -0.4 : 0;
      this.upper.rotation.x = -this.pitch * 0.5;
      this.head.rotation.x = -this.pitch * 0.5;
      this.label.visible = true;
    } else {
      this.deadT += dt;
      this.body.rotation.x = -Math.min(1, this.deadT / 0.4) * Math.PI * 0.48;
      this.label.visible = false;
    }
    // co-op: a downed squadmate gets a marker so you can find and revive them
    if (!this.alive && this.downed) {
      if (!this.downSprite) {
        this.downSprite = nameSprite('✚ REVIVE', '#5dff6a');
        this.downSprite.position.y = 1.2;
        this.root.add(this.downSprite);
      }
      this.downSprite.visible = true;
      this.downSprite.material.opacity = 0.6 + 0.4 * Math.sin(performance.now() / 150);
    } else if (this.downSprite) this.downSprite.visible = false;
  }

  // the 3D character: its animation (running the way they move, not just the way they face), then the pose on
  // top: hands on the gun, and the hips down for crouching or sliding
  _animate(dt, flags, speed, before) {
    const m = this.model;
    const slide = !!(flags & FLAG_BITS.slide);
    const crouch = !slide && !!(flags & FLAG_BITS.crouch);
    let clip = 'idle';
    let rate = 1;
    if (!this.alive) clip = 'die';
    else if (slide) clip = 'idle';
    else if (speed > 0.5) {
      // which way they're going compared with where they face (we look down -z)
      const vx = this.pos.x - before.x;
      const vz = this.pos.z - before.z;
      const f = -(vx * Math.sin(this.yaw) + vz * Math.cos(this.yaw));
      const r = vx * Math.cos(this.yaw) - vz * Math.sin(this.yaw);
      clip = Math.abs(f) >= Math.abs(r) * 0.8 ? (f > 0 ? 'run' : 'back') : r > 0 ? 'right' : 'left';
      if (crouch && clip === 'run' && m.actions.walk) clip = 'walk';
      rate = THREE.MathUtils.clamp(speed / (crouch ? 2.5 : 6), 0.55, 1.4);
    }
    m.play(clip);
    m.mixer.timeScale = rate;
    m.mixer.update(dt);
    this.lowT = THREE.MathUtils.damp(this.lowT || 0, slide ? 0.68 : crouch ? 0.5 : 0, 14, dt);
    this.slideT = THREE.MathUtils.damp(this.slideT || 0, slide ? 1 : 0, 14, dt);
    this.leanT = THREE.MathUtils.damp(this.leanT || 0, slide ? 0.45 : 0, 14, dt);
    this.gunHolder.visible = this.alive;
    if (!this.alive) {
      poseCharacter(m); // lets go of last frame's pose
      return;
    }
    // the gun: against the chest, below their right shoulder wherever the pose has put it, pointing where they look
    const aim = !!(flags & FLAG_BITS.aim);
    const h = GUNS[this.gunId]?.hands;
    const hold = (B) => {
      if (B.upperArmR) this.aimPivot.position.copy(this.root.worldToLocal(B.upperArmR.getWorldPosition(_grip)));
      else this.aimPivot.position.set(AIM.x, AIM.y - this.lowT, 0);
      this.aimPivot.rotation.x = -this.pitch;
      this.gunHolder.position.set(AIM.gx, AIM.gy + (aim ? 0.05 : 0), AIM.chest + (this.gunBack || 0) * AIM.scale + (aim ? 0.04 : 0));
      if (!h) return { grip: null, fore: null };
      this.aimPivot.updateMatrixWorld(true);
      return { grip: this.gunHolder.localToWorld(_grip.fromArray(h.grip)), fore: this.gunHolder.localToWorld(_fore.fromArray(h.fore)) };
    };
    poseCharacter(m, { low: this.lowT, lean: this.leanT, slide: this.slideT, ground: heightAt, hold });
  }

  // a speech bubble over their head for a few seconds
  say(text) {
    if (this.hideBubbles) return;
    if (this.bubble) {
      this.root.remove(this.bubble);
      this.bubble.material.map.dispose();
      this.bubble.material.dispose();
    }
    this.bubble = nameSprite(text, '#ffffff');
    this.bubble.scale.set(2.2, 0.42, 1);
    this.bubble.position.y = 2.65;
    this.root.add(this.bubble);
    this.bubbleT = 3;
  }

  dispose() {
    this.gone = true;
    for (const m of this.mats) m.dispose();
    if (this.model) for (const m of this.model.mats) m.dispose();
    this.label.material.map.dispose();
    this.label.material.dispose();
    this.wolf?.dispose();
  }
}
let teamsMode = true;
const MODES_TEAMS = () => teamsMode;

// Online rooms: connection, lobby screen, other players, objectives and the match HUD.
export class Multiplayer {
  constructor(ctx) {
    this.ctx = ctx; // { scene, effects, audio, account, player, weapon, onMatchStart, onSpawn, onHurt, onDeath, onEnd, onLobby, onLeave, banner, subBanner }
    this.ws = null;
    this.myId = 0;
    this.lobby = null;
    this.avatars = new Map();
    this.parts = [];
    this.snap = null;
    this.mode = 'tdm';
    this.map = 'plains';
    this.inMatch = false;
    this.sendT = 0;
    this.shotT = 0;
    this.objects = new THREE.Group();
    this.feed = [];
    this.myStats = { kills: 0, deaths: 0, headshots: 0 };
    this._bindLobbyUi();
  }

  get connected() {
    return this.ws && this.ws.readyState === WebSocket.OPEN;
  }
  get me() {
    return this.lobby?.players.find((p) => p.id === this.myId);
  }
  get myTeam() {
    return this.me?.team;
  }
  get teams() {
    return MODES[this.mode]?.teams;
  }
  // the custom settings of the match (or of the room, before it starts)
  get settings() {
    return (this.inMatch && this.matchSettings) || this.lobby?.settings || cleanSettings(this.mode, null);
  }
  // an event match: Red vs Blue vs the zombies
  get event() {
    return this.inMatch && !!MODES[this.mode]?.event;
  }
  get infection() {
    return !!MODES[this.mode]?.infection;
  }
  // hide and seek (it runs on the infection rules: hiders are the survivors, seekers the infected)
  get hns() {
    return this.inMatch && !!MODES[this.mode]?.hns;
  }
  get seeker() {
    return this.hns && this.myTeam === INFECTED;
  }
  // seconds until the seekers open their eyes (0 once they have, or before anyone is seeking)
  get countdown() {
    return this.hns && this.seekAt ? Math.max(0, (this.seekAt - Date.now()) / 1000) : 0;
  }
  get oitc() {
    return this.inMatch && !!MODES[this.mode]?.oitc;
  }
  // Juggernaut mode: is that me?
  get isJugg() {
    return this.inMatch && !!MODES[this.mode]?.jugg && this.jugg === this.myId;
  }
  // infection: am I a zombie?
  get infected() {
    return this.infection && this.inMatch && this.myTeam === INFECTED;
  }
  get ladder() {
    return GUN_LADDERS[this.settings.ladder] || GUN_LADDERS.normal;
  }
  isHost() {
    return this.lobby && this.lobby.host === this.myId;
  }

  // ---------------------------------------------------------------- connection
  async create() {
    for (let i = 0; i < 4; i++) {
      const code = makeRoomCode();
      const r = await this._connect(code, true);
      if (r !== 'taken') return r;
    }
    return 'Could not create a room, try again';
  }
  // the event room: everyone in the game plays in this one room. The first one in opens it.
  // fmode: the hourly featured mode the room plays (null for the admin's event)
  async joinEvent(code, fmode = null) {
    let err = await this.join(code);
    if (err && /not found/i.test(err)) {
      err = await this._connect(code, true, true, fmode);
      if (err === 'taken') err = await this.join(code); // someone opened it at the same moment
    }
    return err;
  }
  join(code) {
    code = String(code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{5}$/.test(code)) return Promise.resolve('Room codes are 5 letters/numbers');
    return this._connect(code, false);
  }

  // Resolves with null on success or an error message.
  _connect(code, create, event = false, fmode = null) {
    this.leave(true);
    return new Promise((resolve) => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      let ws;
      try {
        ws = new WebSocket(`${proto}://${location.host}/api/room/${code}/ws${create ? `?create=1${event ? `&event=1${fmode && fmode !== 'event' ? `&fmode=${encodeURIComponent(fmode)}` : ''}` : ''}` : ''}`);
      } catch {
        resolve("Can't connect to the server");
        return;
      }
      this.ws = ws;
      let settled = false;
      const done = (v) => {
        if (!settled) {
          settled = true;
          resolve(v);
        }
      };
      const timer = setTimeout(() => done('Connection timed out'), 8000);
      ws.onopen = () => {
        const a = this.ctx.account;
        // dropin: our solo game is becoming a co-op room for an admin to join (map: the one we were on)
        ws.send(JSON.stringify({ t: 'join', name: a.loggedIn ? a.name : this._guestName(), token: a.token, guest: a.loggedIn ? null : a.guestId, avatar: a.profile.avatar, color: a.profile.color, dropin: create && this.dropinMap ? 1 : 0, map: this.dropinMap || undefined }));
      };
      ws.onmessage = (e) => {
        let m;
        try {
          m = JSON.parse(e.data);
        } catch {
          return;
        }
        if (m.t === 'error') {
          clearTimeout(timer);
          this.kickMsg = m.msg;
          done(m.msg);
          return;
        }
        if (m.t === 'welcome') {
          clearTimeout(timer);
          this.myId = m.id;
          done(null);
        }
        this._onMessage(m);
      };
      ws.onclose = () => {
        clearTimeout(timer);
        done('Disconnected');
        if (this.ws === ws) {
          this.ws = null;
          const wasIn = !!this.lobby;
          this._cleanup();
          if (wasIn) this.ctx.onLeave(this.kickMsg || 'Disconnected from the room');
          this.kickMsg = null;
        }
      };
      ws.onerror = () => done("Can't connect to the server (online play needs the Cloudflare backend)");
    });
  }

  _guestName() {
    let n = null;
    try {
      n = localStorage.getItem('deadplains.guestname');
      if (!n) {
        n = `Guest${Math.floor(1000 + Math.random() * 9000)}`;
        localStorage.setItem('deadplains.guestname', n);
      }
    } catch {
      n = `Guest${Math.floor(1000 + Math.random() * 9000)}`;
    }
    return n;
  }

  send(m) {
    if (this.connected) this.ws.send(JSON.stringify(m));
  }

  // co-op: pass a message to 'host', 'all' or one player id (through the server)
  relay(to, d) {
    if (to === 'me' || to === undefined) return;
    this.send({ t: 'relay', to, d });
  }

  leave(silent = false) {
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.onclose = null;
      ws.close();
    }
    const was = !!this.lobby;
    this._cleanup();
    if (was && !silent) this.ctx.onLeave(null);
  }

  _cleanup() {
    for (const a of this.avatars.values()) {
      this.ctx.scene.remove(a.root);
      a.dispose();
    }
    this.avatars.clear();
    this.parts = [];
    this.objects.removeFromParent();
    this.objects.clear();
    this.lobby = null;
    this.inMatch = false;
    this.snap = null;
  }

  // ---------------------------------------------------------------- messages
  _onMessage(m) {
    switch (m.t) {
      case 'lobby': {
        this.lobby = m;
        this.mode = m.mode;
        this.map = m.map;
        teamsMode = !!MODES[m.mode].teams;
        this._renderLobby();
        if (m.phase === 'lobby' && this.inMatch) {
          this.inMatch = false;
          this._clearMatch();
        }
        if (m.phase === 'lobby') this.ctx.onLobby();
        break;
      }
      case 'start':
        this.mode = m.mode;
        this.map = m.map;
        teamsMode = !!MODES[m.mode].teams;
        this.inMatch = true;
        this.matchSettings = cleanSettings(m.mode, m.settings);
        // an admin joined a solo game: co-op carries on from the wave it was on (not one of the usual choices)
        const w = m.settings?.wave;
        if (MODES[m.mode]?.coop && Number.isInteger(w) && w >= 1 && w <= 300) this.matchSettings.wave = w;
        this.myLevel = 0;
        this.jugg = m.jugg || 0;
        this.endsAt = Date.now() + (m.endsAt - m.now);
        this.seekAt = m.seekAt ? Date.now() + (m.seekAt - m.now) : 0;
        this.myStats = { kills: 0, deaths: 0, headshots: 0 };
        this.feed = [];
        this._renderFeed();
        this.ctx.onMatchStart(m.map, m.mode, m.weather);
        this._buildObjectives();
        this.ctx.onStructures?.(m.structures);
        for (const d of m.drops || []) this.ctx.onDrop?.(d, true);
        break;
      case 'drop':
        this.ctx.onDrop?.(m.d, false);
        break;
      case 'looted':
        this.ctx.onLooted?.(m.id, m.by, m.gun);
        break;
      case 'level':
        // gun game: your next gun (or back one, knifed)
        this.myLevel = m.level;
        this.ctx.onLevel?.(m.level, m.demoted);
        break;
      case 'infected':
        this.ctx.onInfected?.(m.id, m.by, !!m.first);
        break;
      case 'seek':
        // hide and seek: when the seekers open their eyes
        this.seekAt = Date.now() + (m.at - m.now);
        this.ctx.onSeekStart?.();
        break;
      case 'hint':
        this.ctx.onHint?.(m.x, m.z);
        break;
      case 'shield':
        this.ctx.onShield?.(m.id, m.ms);
        break;
      case 'ammo':
        this.ctx.onAmmo?.(m.n | 0);
        break;
      case 'jugg':
        this.jugg = m.id;
        this.ctx.onJugg?.(m.id, this._name(m.id));
        break;
      case 'votes': {
        const el = $('mp-end-vote');
        for (const b of el.querySelectorAll('[data-vote]')) b.querySelector('i').textContent = m.tally[b.dataset.vote] ? ` · ${m.tally[b.dataset.vote]}` : '';
        break;
      }
      case 'built':
        this.ctx.onBuilt?.(m.s);
        break;
      case 'shp':
        this.ctx.onStructureHp?.(m.id, m.hp);
        break;
      case 'sgone':
        this.ctx.onStructureGone?.(m.id, m.by);
        break;
      case 'announce':
        this.ctx.banner('📢 ' + String(m.text).toUpperCase(), `Admin ${m.name}`, 'gold', 4);
        this.ctx.onChat(`📢 ${m.name}`, m.text, '#ffd34d', true);
        break;
      case 'emote':
        if (typeof m.text !== 'string') break;
        const av = this.avatars.get(m.id);
        if (av) {
          av.hideBubbles = this.showBubbles === false;
          av.say(`💬 ${m.text}`);
        }
        this.ctx.onChat(m.name, m.text, this.teams ? TEAM_CSS[this._team(m.id)] : '#ffd38a', false);
        break;
      case 'fx':
        if (this.ctx.onFx) this.ctx.onFx(m);
        break;
      case 'spawn':
        this.ctx.onSpawn(m.p[0], m.p[1], m.yaw, m.hp, !!m.revived);
        break;
      case 'snap':
        this.snap = m;
        this._applySnap(m);
        break;
      case 'hurt':
        this.ctx.onHurt(m.dmg, m.hp, m.from);
        break;
      case 'kill':
        this._onKill(m);
        break;
      case 'shot': {
        const a = this.avatars.get(m.id);
        if (a) a.lastShot = performance.now();
        const o = new THREE.Vector3(...m.o);
        const e = new THREE.Vector3(...m.e);
        if (GUNS[m.g]?.burn) this.ctx.effects.flames(o, e);
        else this.ctx.effects.tracer(o, e);
        this.ctx.audio.shot(GUNS[m.g]?.sound || 'rifle', false, o);
        break;
      }
      case 'relay':
        this.ctx.onRelay(m.from, m.d);
        break;
      case 'healed':
        this.ctx.onMyHp(m.hp);
        break;
      case 'chat':
        this.ctx.onChat(m.name, m.text, this.teams ? TEAM_CSS[m.team] : '#ffd38a', m.admin);
        break;
      case 'msg':
        this.ctx.onChat(null, m.text);
        this._addFeed(`<span class="sys" style="color:${m.team ? TEAM_CSS[m.team] : '#e9d9b8'}">${esc(m.text)}</span>`);
        if (m.big) this.ctx.banner(m.text.toUpperCase().slice(0, 30), '', m.team === this.myTeam ? 'gold' : 'red', 2);
        break;
      case 'left': {
        const a = this.avatars.get(m.id);
        if (a) {
          this.ctx.scene.remove(a.root);
          a.dispose();
          this.avatars.delete(m.id);
          this._rebuildParts();
        }
        break;
      }
      case 'end':
        this._onEnd(m);
        break;
    }
  }

  _name(id) {
    if (id === 0) return '🧟 Zombies'; // events: the zombies got them
    const p = this.lobby?.players.find((x) => x.id === id);
    return p ? p.name : '???';
  }
  _team(id) {
    return this.lobby?.players.find((x) => x.id === id)?.team;
  }

  _onKill(m) {
    const killer = this._name(m.k);
    const victim = this._name(m.v);
    const kc = this.teams ? TEAM_CSS[this._team(m.k)] : '#ffd38a';
    const vc = this.teams ? TEAM_CSS[this._team(m.v)] : '#e9d9b8';
    const gun = GUNS[m.g];
    const icon = this.infection && this._team(m.k) === INFECTED ? (MODES[this.mode]?.hns ? '🔎' : '🧟') : m.mel ? '🔪' : gun ? gun.icon : '🔫';
    this._addFeed(`<b style="color:${kc}">${esc(killer)}</b> <span class="gun">${icon}${m.head ? ' 🎯' : ''}</span> <b style="color:${vc}">${esc(victim)}</b>`);
    if (m.k === this.myId) {
      this.myStats.kills++;
      if (m.head) this.myStats.headshots++;
      this.ctx.onKillConfirmed(victim, m.head, m.v);
    }
    if (m.v === this.myId) {
      this.myStats.deaths++;
      this.ctx.onDeath(killer, m.k);
    }
    const a = this.avatars.get(m.v);
    if (a) {
      a.alive = false;
      a.deadT = 0;
    }
  }

  _addFeed(html) {
    this.feed.unshift({ html, t: performance.now() });
    this.feed = this.feed.slice(0, 6);
    this._renderFeed();
  }
  _renderFeed() {
    $('killfeed').innerHTML = this.feed.map((f) => `<div>${f.html}</div>`).join('');
  }

  _applySnap(m) {
    const seen = new Set();
    for (const row of m.ps) {
      const [id, x, y, z, yaw, pitch, gun, hp, flags, alive] = row;
      seen.add(id);
      if (id === this.myId) {
        this.myHp = hp;
        this.ctx.onMyHp(hp); // health regen and heals come from the server in PvP
        continue;
      }
      let a = this.avatars.get(id);
      const info = this.lobby?.players.find((p) => p.id === id);
      if (a && info && a.team !== info.team) {
        // changed side (infection): rebuild them in their new colours
        this.ctx.scene.remove(a.root);
        a.dispose();
        this.avatars.delete(id);
        a = null;
      }
      if (!a) {
        if (!info) continue;
        const color = this.hns ? TEAM_COLOR[info.team] : this.infection ? (info.team === INFECTED ? ZOMBIE_GREEN : TEAM_COLOR[SURVIVORS]) : this.teams ? TEAM_COLOR[info.team] : new THREE.Color(info.color || '#888888').getHex();
        a = new Avatar(info, color, !!(this.infection || this.teams));
        a.team = info.team;
        this.avatars.set(id, a);
        this.ctx.scene.add(a.root);
        this._rebuildParts();
      }
      // bots this game moves itself are already where they should be (the server's copy is a little behind)
      if (a.localBot && !this.isHost()) a.localBot = false;
      // (but where they respawn comes from the server)
      if (!a.localBot || !alive || !a.alive) {
        a.target.set(x, y, z);
        a.targetYaw = yaw;
        a.pitch = pitch;
      }
      a.flags = flags;
      a.hp = hp;
      if (alive && !a.alive) {
        a.alive = true;
        a.fresh = true;
      }
      a.alive = !!alive;
      a.downed = !alive && !!MODES[this.mode]?.coop;
      a.setGun(gun);
      a.level = row[13] || 0;
    }
    for (const id of [...this.avatars.keys()]) {
      if (!seen.has(id)) {
        const a = this.avatars.get(id);
        this.ctx.scene.remove(a.root);
        a.dispose();
        this.avatars.delete(id);
        this._rebuildParts();
      }
    }
  }

  // the wolf model finished loading: swap the block wolves for it
  refreshPets() {
    for (const a of this.avatars.values()) a.wolf?.refresh();
  }

  _rebuildParts() {
    this.parts = [];
    for (const a of this.avatars.values()) for (const p of a.parts) this.parts.push(p);
  }

  // Can I damage this player?
  isEnemy(id) {
    if (MODES[this.mode]?.coop) return false;
    if (!this.teams) return true;
    return this._team(id) !== this.myTeam;
  }
  isAlive(id) {
    return this.avatars.get(id)?.alive;
  }

  reportHit(id, dmg, head, melee = false) {
    this.send({ t: 'hit', id, dmg: Math.round(dmg * 10) / 10, head, melee });
  }

  reportShot(origin, end) {
    const now = performance.now();
    if (now - this.shotT < 60) return;
    this.shotT = now;
    const r = (v) => Math.round(v * 100) / 100;
    this.send({ t: 'shot', o: [r(origin.x), r(origin.y), r(origin.z)], e: [r(end.x), r(end.y), r(end.z)] });
  }

  // ---------------------------------------------------------------- objectives
  _buildObjectives() {
    this.objects.clear();
    this.ctx.scene.add(this.objects);
    this.pointRing = null;
    this.flagMeshes = {};
    if (this.mode === 'koth') {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(POINT.radius - 0.4, POINT.radius, 48),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.set(POINT.x, heightAt(POINT.x, POINT.z) + 0.25, POINT.z);
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.4, 0.6, 30, 12, 1, true),
        new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false })
      );
      beam.position.set(POINT.x, ring.position.y + 15, POINT.z);
      this.objects.add(ring, beam);
      this.pointRing = ring;
      this.pointBeam = beam;
    }
    if (this.mode === 'ctf') {
      for (const team of ['red', 'blue']) {
        const [bx, bz] = FLAG_BASES[team];
        const pad = new THREE.Mesh(
          new THREE.RingGeometry(2.4, 3.2, 32),
          new THREE.MeshBasicMaterial({ color: TEAM_COLOR[team], transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false })
        );
        pad.rotation.x = -Math.PI / 2;
        pad.position.set(bx, heightAt(bx, bz) + 0.2, bz);
        this.objects.add(pad);
        const flag = new THREE.Group();
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 3, 6), new THREE.MeshStandardMaterial({ color: 0xcccccc }));
        pole.position.y = 1.5;
        const cloth = new THREE.Mesh(
          new THREE.PlaneGeometry(1.4, 0.9, 6, 1),
          new THREE.MeshStandardMaterial({ color: TEAM_COLOR[team], side: THREE.DoubleSide, emissive: TEAM_COLOR[team], emissiveIntensity: 0.3 })
        );
        cloth.position.set(0.72, 2.5, 0);
        flag.add(pole, cloth);
        const beam = new THREE.Mesh(
          new THREE.CylinderGeometry(0.2, 0.3, 20, 10, 1, true),
          new THREE.MeshBasicMaterial({ color: TEAM_COLOR[team], transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, depthWrite: false })
        );
        beam.position.y = 10;
        flag.add(beam);
        this.objects.add(flag);
        this.flagMeshes[team] = { flag, cloth };
      }
    }
  }

  _clearMatch() {
    for (const a of this.avatars.values()) {
      this.ctx.scene.remove(a.root);
      a.dispose();
    }
    this.avatars.clear();
    this.parts = [];
    this.objects.removeFromParent();
    this.objects.clear();
    $('mp-hud').classList.add('hidden');
    $('respawn').classList.add('hidden');
    $('scoreboard').classList.add('hidden');
    this.ctx.defend?.stop();
    document.body.classList.remove('infected');
    this.ctx.onMatchCleared?.();
  }

  // ---------------------------------------------------------------- per frame
  update(dt, t) {
    if (!this.inMatch) return;
    for (const a of this.avatars.values()) {
      a.update(dt, a.flags || 0);
      // hide and seek: seekers don't get to see where hiders are from their names (or their chat bubbles)
      if (this.seeker && a.team === SURVIVORS) {
        a.label.visible = false;
        if (a.bubble) a.bubble.visible = false;
      }
      // their wolf companion, if they have one out (not in hide and seek: it would give them away)
      const info = this.lobby?.players.find((p) => p.id === a.id);
      const pet = this.hns ? null : info?.pet;
      if (pet && !a.wolf) a.wolf = new Wolf(this.ctx.scene, pet);
      if (a.wolf) {
        a.wolf.look.root.visible = !!pet; // it never dies, even when they do
        if (pet) {
          a.wolf.setColor(pet);
          a.wolf.setLevel(info?.petLvl || 1);
          a.wolf.update(dt, a.root.position, { yaw: a.yaw, spot: info?.petSpot });
        }
      }
      // the name tag follows who's on your side (teams can change mid-match)
      const ally = !this.isEnemy(a.id);
      if (a.label.userData.ally !== ally) {
        a.root.remove(a.label);
        a.label.material.map.dispose();
        a.label.material.dispose();
        a.label = tagSprite(a.info.name, ally);
        a.label.position.y = 2.35;
        a.root.add(a.label);
      }
    }

    // send our state ~15 times a second
    this.sendT -= dt;
    const p = this.ctx.player;
    if (this.sendT <= 0 && !p.dead) {
      this.sendT = 1 / 15;
      const flags = (p.crouching ? FLAG_BITS.crouch : 0) | (this.ctx.weapon.ads > 0.5 ? FLAG_BITS.aim : 0) | (p.climbing ? FLAG_BITS.climb : 0) | (p.sliding ? FLAG_BITS.slide : 0) | (this.ctx.inTank?.() ? TANK_FLAG : 0);
      const r = (v) => Math.round(v * 100) / 100;
      this.send({ t: 's', p: [r(p.pos.x), r(p.pos.y), r(p.pos.z)], r: [r(p.yaw), r(p.pitch)], g: this.ctx.weapon.def.id, f: flags });
    }

    // objectives
    const s = this.snap;
    if (s && this.pointRing && s.pt) {
      const owner = s.pt.owner;
      const col = owner ? TEAM_COLOR[owner] : s.pt.contested ? 0xffd34d : 0xffffff;
      this.pointRing.material.color.setHex(col);
      this.pointBeam.material.color.setHex(col);
      this.pointRing.rotation.z += dt * 0.3;
    }
    if (s && s.fl && this.flagMeshes) {
      for (const team of ['red', 'blue']) {
        const f = s.fl[team];
        const fm = this.flagMeshes[team];
        if (!f || !fm) continue;
        let x = f.pos[0];
        let z = f.pos[1];
        let y = heightAt(x, z);
        if (f.state === 'carried') {
          const carrier = f.carrier === this.myId ? { pos: p.pos } : this.avatars.get(f.carrier);
          if (carrier) {
            x = carrier.pos.x;
            y = carrier.pos.y + 0.8;
            z = carrier.pos.z;
          }
        }
        fm.flag.position.set(x, y, z);
        fm.flag.visible = !(f.state === 'carried' && f.carrier === this.myId);
        const pos = fm.cloth.geometry.attributes.position;
        for (let i = 0; i < pos.count; i++) {
          const px = pos.getX(i);
          pos.setZ(i, Math.sin(t * 6 + px * 4) * 0.12 * (px + 0.7));
        }
        pos.needsUpdate = true;
      }
    }
    this._renderHud();
  }

  // markers for the minimap
  minimapMarkers() {
    const out = [];
    const now = performance.now();
    for (const a of this.avatars.values()) {
      if (!a.alive) continue;
      const enemy = this.isEnemy(a.id);
      // enemies only show briefly after they shoot
      if (enemy && now - a.lastShot > 2000) continue;
      out.push({ x: a.pos.x, z: a.pos.z, color: enemy ? '#ff4040' : MODES[this.mode]?.coop ? '#5ea2ff' : TEAM_CSS[a.info.team] || '#5ea2ff', r: 3 });
    }
    if (this.ctx.defend?.active) out.push(...this.ctx.defend.minimapMarkers());
    if (this.mode === 'koth') out.push({ x: POINT.x, z: POINT.z, color: this.snap?.pt?.owner ? TEAM_CSS[this.snap.pt.owner] : '#ffffff', r: POINT.radius, shape: 'ring' });
    if (this.mode === 'ctf' && this.snap?.fl) {
      for (const team of ['red', 'blue']) {
        const f = this.snap.fl[team];
        const fm = this.flagMeshes?.[team];
        const x = fm ? fm.flag.position.x : f.pos[0];
        const z = fm ? fm.flag.position.z : f.pos[1];
        out.push({ x, z, color: TEAM_CSS[team], r: 4, shape: 'diamond' });
      }
    }
    return out;
  }

  _renderHud() {
    const s = this.snap;
    if (!s) return;
    $('mp-hud').classList.remove('hidden');
    const left = s.left ?? 0;
    const time = this.settings?.time === 0 ? '♾️' : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    let html = '';
    const limit = limitFor(this.mode, this.settings);
    if (this.hns) {
      const team = (r) => this._team(r[0]);
      const hiding = s.ps.filter((r) => team(r) === SURVIVORS).length;
      const seeking = s.ps.length - hiding;
      const count = Math.ceil(this.countdown);
      const obj = !seeking ? 'Get ready to hide…' : count ? `🙈 The seekers open their eyes in <b>${count}</b>` : 'Seekers 🔎 vs Hiders 🙈 · stay hidden until the time runs out';
      html = `<div class="mp-score"><span class="blue">${hiding}</span><span class="time">${time}</span><span class="red">${seeking}</span></div>
        <div class="mp-obj">${obj}</div>
        <div class="mp-team">${this.seeker ? '<b style="color:#ff5d4d">🔎 SEEKER</b> · find them and tag them (knife)' : '<b style="color:#5ea2ff">🙈 HIDER</b> · stay hidden: you can\'t fight back'}</div>`;
    } else if (this.infection) {
      const team = (r) => this._team(r[0]);
      const surv = s.ps.filter((r) => team(r) === SURVIVORS).length;
      const inf = s.ps.length - surv;
      const started = s.ps.some((r) => team(r) === INFECTED);
      html = `<div class="mp-score"><span class="blue">${surv}</span><span class="time">${time}</span><span class="zomb">${inf}</span></div>
        <div class="mp-obj">${started ? 'Survivors 🧍 vs Zombies 🧟 · survive until the time runs out' : 'Spread out! Someone is about to turn…'}</div>
        <div class="mp-team">${this.infected ? '<b class="zomb">🧟 YOU ARE A ZOMBIE</b> · claw the survivors (knife)' : '<b style="color:#5ea2ff">🧍 SURVIVOR</b> · stay alive'}</div>`;
    } else if (MODES[this.mode]?.gungame) {
      const rows = [...s.ps].sort((a, b) => (b[13] || 0) - (a[13] || 0) || b[10] - a[10]);
      const lead = rows[0];
      const ladder = this.ladder;
      const lvl = Math.min(this.myLevel || 0, ladder.length - 1);
      const g = GUNS[ladder[lvl]];
      html = `<div class="mp-score"><span class="time">${time}</span></div>
        <div class="mp-obj">Gun ${lvl + 1}/${ladder.length}: <b>${g.icon} ${esc(g.name)}</b>${lvl < ladder.length - 1 ? ` · next ${GUNS[ladder[lvl + 1]].icon}` : ' · <b style="color:#ffd34d">knife kill to win!</b>'}</div>
        <div class="mp-team">Leader: <b>${lead ? esc(this._name(lead[0])) : '-'}</b> (gun ${lead ? Math.min(ladder.length, (lead[13] || 0) + 1) : 1}/${ladder.length})</div>`;
    } else if (MODES[this.mode]?.coop) {
      const up = s.ps.filter((r) => r[9]).length;
      html = `<div class="mp-obj">${MODES[this.mode].name.toUpperCase()} · ${up}/${s.ps.length} of the squad standing</div>${this.ctx.defend?.active ? this.ctx.defend.hudHtml() : ''}`;
    } else if (this.teams) {
      html = `<div class="mp-score"><span class="red">${s.sc.red}</span><span class="time">${time}</span><span class="blue">${s.sc.blue}</span></div>`;
      const mode = MODES[this.mode];
      let obj = `${mode.name} · ${limit === Infinity ? 'no limit' : `first to ${limit}`}`;
      if (this.mode === 'koth' && s.pt) {
        const prog = s.pt.progress;
        const owner = s.pt.owner ? `<b style="color:${TEAM_CSS[s.pt.owner]}">${s.pt.owner.toUpperCase()} holds the point</b>` : 'Point is neutral';
        obj = `${owner}${s.pt.contested ? ' · <b style="color:#ffd34d">CONTESTED</b>' : ''}
          <div class="cap"><div class="cap-red" style="width:${Math.max(0, -prog) / 2}%"></div><div class="cap-blue" style="width:${Math.max(0, prog) / 2}%"></div></div>`;
      }
      if (this.mode === 'ctf' && s.fl) {
        const st = (team) => {
          const f = s.fl[team];
          return f.state === 'home' ? 'home' : f.state === 'dropped' ? 'dropped' : `taken by ${esc(this._name(f.carrier))}`;
        };
        obj = `<span style="color:${TEAM_CSS.red}">Red flag: ${st('red')}</span> · <span style="color:${TEAM_CSS.blue}">Blue flag: ${st('blue')}</span>`;
      }
      html += `<div class="mp-obj">${obj}</div><div class="mp-team">You are on <b style="color:${TEAM_CSS[this.myTeam]}">${(this.myTeam || '').toUpperCase()}</b></div>`;
    } else {
      const rows = [...s.ps].sort((a, b) => b[10] - a[10]);
      const lead = rows[0];
      const mine = rows.find((r) => r[0] === this.myId);
      html = `<div class="mp-score"><span class="time">${time}</span></div><div class="mp-obj">You: <b>${mine ? mine[10] : 0}</b> kills · Leader: <b>${lead ? esc(this._name(lead[0])) : '-'}</b> (${lead ? lead[10] : 0}) · ${limit === Infinity ? 'no limit' : `first to ${limit}`}</div>`;
    }
    if (this._hudHtml !== html) {
      this._hudHtml = html;
      $('mp-hud').innerHTML = html;
    }
    if (!$('scoreboard').classList.contains('hidden')) this.renderScoreboard();
  }

  renderScoreboard() {
    const s = this.snap;
    if (!s) return;
    const rows = [...s.ps].sort((a, b) => b[12] - a[12] || b[10] - a[10]);
    const line = (r) => {
      const team = this._team(r[0]);
      return `<tr class="${r[0] === this.myId ? 'me' : ''}"><td style="color:${this.teams ? TEAM_CSS[team] : '#e9d9b8'}">${esc(this._name(r[0]))}</td><td>${r[10]}</td><td>${r[11]}</td><td>${r[12]}</td></tr>`;
    };
    $('scoreboard').innerHTML = `<h3>${MODES[this.mode].name} · ${MAPS[this.map].name} · Room ${this.lobby?.code}</h3>
      <table class="board"><tr><th>Player</th><th>Kills</th><th>Deaths</th><th>Score</th></tr>${rows.map(line).join('')}</table>`;
  }

  _onEnd(m) {
    this.inMatch = false;
    let title;
    let won = false;
    if (m.winner === 'coop') {
      won = m.reason === 'extracted';
      title = won ? `🚁 EXTRACTED · WAVE ${m.wave}` : m.reason === 'points' ? `OVERRUN · WAVE ${m.wave}` : `RUN OVER · WAVE ${m.wave}`;
    }
    else if (m.winner === 'draw') title = 'DRAW';
    else if (this.infection) {
      won = m.winner === this.myTeam;
      if (MODES[this.mode]?.hns) title = m.winner === INFECTED ? 'THE SEEKERS FOUND EVERYONE' : 'THE HIDERS STAYED HIDDEN';
      else title = m.winner === INFECTED ? 'THE ZOMBIES GOT EVERYONE' : 'THE SURVIVORS HELD OUT';
    }
    else if (this.teams) {
      won = m.winner === this.myTeam;
      title = `${String(m.winner).toUpperCase()} TEAM WINS`;
    } else {
      won = m.winner === this.myId;
      title = won ? 'YOU WIN!' : `${this._name(m.winner).toUpperCase()} WINS`;
    }
    const rows = [...m.board].sort((a, b) => b.score - a.score || b.kills - a.kills);
    $('mp-end-title').textContent = title;
    $('mp-end-title').className = won ? 'win' : '';
    $('mp-end-table').innerHTML = `<table class="board"><tr><th>Player</th><th>Kills</th><th>Deaths</th><th>Score</th></tr>${rows
      .map((r) => `<tr class="${r.id === this.myId ? 'me' : ''}"><td style="color:${this.teams ? TEAM_CSS[r.team] : '#e9d9b8'}">${esc(r.name)}</td><td>${r.kills}</td><td>${r.deaths}</td><td>${r.score}</td></tr>`)
      .join('')}</table>`;
    // vote for the next map
    $('mp-end-vote').innerHTML = `<span class="muted small">Vote for the next map:</span> ${MP_MAPS.map((id) => `<button class="btn small ghost" data-vote="${id}">${esc(MAPS[id].name)}<i></i></button>`).join('')}`;
    for (const b of $('mp-end-vote').querySelectorAll('[data-vote]'))
      b.onclick = () => {
        this.send({ t: 'vote', map: b.dataset.vote });
        for (const o of $('mp-end-vote').querySelectorAll('[data-vote]')) o.classList.toggle('on', o === b);
      };
    this.ctx.onEnd({ won, kills: this.myStats.kills, headshots: this.myStats.headshots, coop: m.winner === 'coop', wave: m.wave || 0, mode: m.mode, extracted: m.reason === 'extracted', myTeam: this.myTeam });
  }

  // ---------------------------------------------------------------- lobby screen
  _bindLobbyUi() {
    $('lobby').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.mode) this.send({ t: 'mode', mode: b.dataset.mode });
      if (b.dataset.map) this.send({ t: 'map', map: b.dataset.map });
      if (b.dataset.team) this.send({ t: 'team', team: b.dataset.team });
      if (b.dataset.kick) this.send({ t: 'kick', id: Number(b.dataset.kick) });
      if (b.dataset.moveteam) this.send({ t: 'setteam', id: Number(b.dataset.pid), team: b.dataset.moveteam });
      if (b.dataset.teamop) this.send({ t: 'teamops', op: b.dataset.teamop });
      if (b.id === 'lobby-start') this.send({ t: 'start' });
      if (b.id === 'lobby-reset') for (const o of MODE_SETTINGS[this.mode] || []) this.send({ t: 'set', key: o.key, value: o.def });
      if (b.id === 'lobby-leave') this.leave();
      if (b.id === 'lobby-copy') {
        navigator.clipboard?.writeText(this.lobby.code).then(
          () => (b.textContent = 'COPIED!'),
          () => {}
        );
      }
    });
  }

  // the host's custom settings for this mode (everyone else just sees them)
  _renderSettings(host) {
    const list = MODE_SETTINGS[this.lobby.mode] || [];
    const set = this.lobby.settings || {};
    const el = $('lobby-settings');
    const botsOk = !MODES[this.lobby.mode]?.event; // every mode but the admin's event
    const key = JSON.stringify([this.lobby.mode, set, host, this.lobby.open, this.lobby.bots]);
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    // bots first: how many AI players join the match (PvP modes)
    const bots = botsOk
      ? `<label class="lset"><span>🤖 Bots</span><select data-bots ${host ? '' : 'disabled'}>${[0, 1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}" ${n === (this.lobby.bots || 0) ? 'selected' : ''}>${n ? `${n} bot${n > 1 ? 's' : ''}` : 'No bots'}</option>`).join('')}</select></label>`
      : '';
    el.innerHTML = `<h4>Match settings${host ? '' : ' <span class="muted small">(the host picks these)</span>'}</h4><div class="lset-grid">${bots}${list
      .map(
        (o) => `<label class="lset"><span>${esc(o.label)}</span><select data-set="${o.key}" ${host ? '' : 'disabled'}>${o.options
          .map(([v, n]) => `<option value="${esc(v)}" ${v === set[o.key] ? 'selected' : ''}>${esc(n)}${v === o.def ? ' ·' : ''}</option>`)
          .join('')}</select></label>`,
      )
      .join('')}<label class="lset"><span>${this.lobby.open ? '🌍' : '🔒'} Who can join</span><select data-open ${host ? '' : 'disabled'}><option value="0" ${this.lobby.open ? '' : 'selected'}>🔒 Private: only people with the code</option><option value="1" ${this.lobby.open ? 'selected' : ''}>🌍 Public: quick join can put anyone here</option></select></label>
</div>${botsOk ? '' : '<p class="muted small">🤖 No bots in events.</p>'}${host ? '<button id="lobby-reset" class="btn small ghost">BACK TO NORMAL</button>' : ''}`;
    el.querySelector('select[data-open]').addEventListener('change', (e) => this.send({ t: 'open', on: e.target.value === '1' }));
    el.querySelector('select[data-bots]')?.addEventListener('change', (e) => this.send({ t: 'bots', n: Number(e.target.value) }));
    el.querySelectorAll('select[data-set]').forEach((sel) =>
      sel.addEventListener('change', () => {
        const o = list.find((x) => x.key === sel.dataset.set);
        const opt = o?.options.find(([v]) => String(v) === sel.value);
        if (opt) this.send({ t: 'set', key: o.key, value: opt[0] });
      }),
    );
  }

  _renderLobby() {
    const l = this.lobby;
    if (!l) return;
    const mode = MODES[l.mode];
    // nobody hosts the event room: no settings, start button or kicking (except admins)
    const host = this.isHost() && !mode.event && !l.featured; // the featured mode has no host either
    const canKick = host || this.me?.admin;
    const admin = !!this.me?.admin;
    // admins can move anyone between teams
    const mover = (p) => (admin && mode.teams ? ['red', 'blue'].filter((t) => t !== p.team).map((t) => `<button class="kick tmove ${t}" data-moveteam="${t}" data-pid="${p.id}" title="Move to ${t}">→${t === 'red' ? 'R' : 'B'}</button>`).join('') : '');
    const player = (p) =>
      `<div class="lp ${p.id === this.myId ? 'me' : ''}"><span>${esc(p.avatar)}</span><b style="color:${esc(p.color)}">${esc(p.name)}</b>${p.admin ? '<i class="admin">⭐ADMIN</i>' : ''}${p.id === l.host && !mode.event && !l.featured ? '<i>HOST</i>' : ''}${p.account ? '' : '<em>guest</em>'}${mover(p)}${canKick && p.id !== this.myId ? `<button class="kick" data-kick="${p.id}" title="Kick">✕</button>` : ''}</div>`;
    let roster;
    if (mode.teams && !mode.autoTeams) {
      roster = ['red', 'blue']
        .map(
          (team) => `<div class="team ${team}"><h4>${team.toUpperCase()}</h4>${l.players.filter((p) => p.team === team).map(player).join('') || '<p class="muted">empty</p>'}
          ${this.myTeam !== team && l.phase === 'lobby' ? `<button data-team="${team}" class="btn small ghost">JOIN ${team.toUpperCase()}</button>` : ''}</div>`
        )
        .join('');
    } else {
      roster = `<div class="team ffa"><h4>${mode.coop ? 'SQUAD' : 'PLAYERS'}</h4>${l.players.map(player).join('')}</div>`;
      if (mode.hns) roster += '<p class="muted small">Teams are picked by the game: everyone starts as a hider, then the seekers are picked.</p>';
      else if (mode.infection) roster += '<p class="muted small">Teams are picked by the game: everyone starts as a survivor.</p>';
    }
    if (admin && mode.teams) roster += `<div class="admin-teams"><span class="muted small">⭐ Admin teams:</span><button class="btn small ghost" data-teamop="shuffle">🔀 SHUFFLE</button><button class="btn small ghost" data-teamop="balance">⚖️ BALANCE</button><button class="btn small ghost" data-teamop="swap">⇄ SWAP SIDES</button></div>`;
    $('lobby-code').textContent = l.code;
    $('lobby-modes').innerHTML = Object.values(MODES)
      .filter((m) => !m.hidden || m.id === l.mode)
      .map((m) => `<button data-mode="${m.id}" class="chipbtn ${m.id === l.mode ? 'on' : ''}" ${host ? '' : 'disabled'} title="${esc(m.desc)}">${m.name}</button>`)
      .join('');
    $('lobby-maps').innerHTML = MP_MAPS.map((id) => [id, MAPS[id]])
      .map(([id, m]) => `<button data-map="${id}" class="chipbtn ${id === l.map ? 'on' : ''}" ${host ? '' : 'disabled'}>${m.name}</button>`)
      .join('');
    $('lobby-desc').textContent = mode.desc;
    this._renderSettings(host && l.phase === 'lobby');
    $('lobby-roster').innerHTML = roster;
    const start = $('lobby-start');
    start.style.display = host && l.phase === 'lobby' ? '' : 'none';
    $('lobby-wait').textContent = l.phase === 'playing' ? 'Match in progress, joining…' : host ? `${l.players.length} player${l.players.length === 1 ? '' : 's'} in the room` : l.featured || mode.event ? 'Starting by itself…' : 'Waiting for the host to start…';
  }
}
