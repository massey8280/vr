import * as THREE from 'three';

const PINCH_START = 0.018; // metres between thumb tip and index tip
const PINCH_END = 0.035;
const HAND_JOINTS = [
  'wrist',
  'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip',
  'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate', 'index-finger-phalanx-distal', 'index-finger-tip',
  'middle-finger-metacarpal', 'middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal', 'middle-finger-tip',
  'ring-finger-metacarpal', 'ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal', 'ring-finger-tip',
  'pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal', 'pinky-finger-tip',
];

/**
 * A Manipulator is anything that can grab and poke: an XR controller,
 * a tracked hand, or the desktop mouse. All poses are in world space.
 */
export class Manipulator {
  constructor(id) {
    this.id = id;
    this.mode = 'none'; // 'controller' | 'hand' | 'mouse' | 'none'
    this.side = 'none';
    this.active = false;
    this.tracked = false; // pose currently valid (false while hand/controller tracking is lost)
    this.position = new THREE.Vector3(); // grab point
    this.quaternion = new THREE.Quaternion(); // grab orientation
    this.tip = new THREE.Vector3(); // poke point
    this.tipRadius = 0.012;
    this.rayOrigin = new THREE.Vector3();
    this.rayDirection = new THREE.Vector3(0, 0, -1);
    this.rayValid = false;
    this.grab = false;
    this.grabStarted = false;
    this.grabEnded = false;
    this.velocity = new THREE.Vector3(); // smoothed linear velocity of grab point
    this.angularVelocity = new THREE.Vector3();
    this.history = []; // recent {t, p, q}
    this.gamepad = null;
    this.buttons = { a: false, b: false, aStarted: false, bStarted: false };
    this.stick = new THREE.Vector2();
    this.held = null; // set by GrabSystem
    this.hovered = null;
    this.pokeEnabled = true;
  }

  setGrab(pressed) {
    this.grabStarted = pressed && !this.grab;
    this.grabEnded = !pressed && this.grab;
    this.grab = pressed;
  }

  recordHistory(time) {
    this.history.push({ t: time, p: this.position.clone(), q: this.quaternion.clone() });
    while (this.history.length > 8) this.history.shift();
    const h = this.history;
    if (h.length >= 3) {
      // Average velocity over the window (robust to hand-tracking jitter).
      const a = h[0];
      const b = h[h.length - 1];
      const dt = b.t - a.t;
      if (dt > 1e-4) {
        this.velocity.subVectors(b.p, a.p).divideScalar(dt);
        const dq = b.q.clone().multiply(a.q.clone().invert());
        if (dq.w < 0) { dq.x = -dq.x; dq.y = -dq.y; dq.z = -dq.z; dq.w = -dq.w; }
        const angle = 2 * Math.acos(Math.min(1, dq.w));
        const s = Math.sqrt(1 - dq.w * dq.w);
        if (s > 1e-4) this.angularVelocity.set(dq.x / s, dq.y / s, dq.z / s).multiplyScalar(angle / dt);
        else this.angularVelocity.set(0, 0, 0);
      }
    }
  }

  pulse(intensity = 0.5, duration = 40) {
    const actuator = this.gamepad && this.gamepad.hapticActuators && this.gamepad.hapticActuators[0];
    try {
      if (actuator && actuator.pulse) actuator.pulse(intensity, duration);
      else if (this.gamepad && this.gamepad.vibrationActuator) {
        this.gamepad.vibrationActuator.playEffect('dual-rumble', { duration, strongMagnitude: intensity, weakMagnitude: intensity });
      }
    } catch (e) { /* haptics are optional */ }
  }
}

/**
 * Tracks XR controllers and hands and exposes them as Manipulators.
 */
export class XRInput {
  constructor(renderer, rig) {
    this.renderer = renderer;
    this.rig = rig;
    this.slots = [];
    for (let i = 0; i < 2; i++) this.slots.push(this.createSlot(i));
    this.manipulators = this.slots.map(s => s.manip);
  }

  createSlot(index) {
    const xr = this.renderer.xr;
    const targetRay = xr.getController(index);
    const grip = xr.getControllerGrip(index);
    const hand = xr.getHand(index);
    this.rig.add(targetRay, grip, hand);

    const manip = new Manipulator('xr' + index);
    const slot = { index, targetRay, grip, hand, manip, source: null, visuals: null };

    // Controller visual: a simple stylised controller so we need no network assets.
    const ctrlVisual = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2a2f3a, roughness: 0.5, metalness: 0.2 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xffb347, emissive: 0x553300, roughness: 0.4 });
    const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.019, 0.1, 16), bodyMat);
    handle.rotation.x = -Math.PI / 2 + 0.35;
    handle.position.set(0, -0.01, 0.03);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.028, 20, 14), bodyMat);
    head.scale.set(1, 0.6, 1);
    head.position.set(0, 0.012, -0.03);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.009, 12, 8), accentMat);
    tip.position.set(0, 0, -0.06);
    ctrlVisual.add(handle, head, tip);
    grip.add(ctrlVisual);

    // Pointer ray
    const rayGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
    const rayLine = new THREE.Line(rayGeom, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }));
    rayLine.scale.z = 2;
    rayLine.visible = false;
    targetRay.add(rayLine);
    const rayDot = new THREE.Mesh(new THREE.SphereGeometry(0.012, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffd28a }));
    rayDot.visible = false;

    // Hand visual: instanced spheres for joints.
    const jointMesh = new THREE.InstancedMesh(
      new THREE.SphereGeometry(1, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xf0d6c2, roughness: 0.6, emissive: 0x201510 }),
      HAND_JOINTS.length,
    );
    jointMesh.frustumCulled = false;
    jointMesh.visible = false;

    slot.visuals = { ctrlVisual, rayLine, rayDot, jointMesh };

    targetRay.addEventListener('connected', (e) => {
      slot.source = e.data;
      manip.side = e.data.handedness || 'none';
      manip.mode = e.data.hand ? 'hand' : 'controller';
      manip.gamepad = e.data.gamepad || null;
      manip.active = true;
    });
    targetRay.addEventListener('disconnected', () => {
      slot.source = null;
      manip.active = false;
      manip.mode = 'none';
      manip.gamepad = null;
      manip.setGrab(false);
      manip.history.length = 0;
    });
    return slot;
  }

  /** Visuals that live in world space (added by caller to the scene). */
  get worldVisuals() {
    return this.slots.flatMap(s => [s.visuals.jointMesh, s.visuals.rayDot]);
  }

  update(time) {
    const m4 = new THREE.Matrix4();
    const scale = new THREE.Vector3();
    for (const slot of this.slots) {
      const { manip, source, targetRay, grip, hand, visuals } = slot;
      if (!source) {
        manip.tracked = false;
        visuals.ctrlVisual.visible = false;
        visuals.jointMesh.visible = false;
        visuals.rayLine.visible = false;
        visuals.rayDot.visible = false;
        manip.rayValid = false;
        continue;
      }
      // An input source can switch between hand and controller.
      manip.mode = source.hand ? 'hand' : 'controller';
      manip.gamepad = source.gamepad || null;

      targetRay.updateMatrixWorld(true);
      manip.rayOrigin.setFromMatrixPosition(targetRay.matrixWorld);
      manip.rayDirection.set(0, 0, -1).transformDirection(targetRay.matrixWorld);
      manip.rayValid = targetRay.visible !== false;

      if (manip.mode === 'controller') {
        if (grip.visible === false) {
          // Grip pose lost: park this controller (no poking, no stale button presses).
          if (manip.tracked) manip.history.length = 0;
          manip.tracked = false;
          visuals.ctrlVisual.visible = false;
          manip.setGrab(false);
          continue;
        }
        if (!manip.tracked) manip.history.length = 0;
        manip.tracked = true;
        visuals.ctrlVisual.visible = true;
        visuals.jointMesh.visible = false;
        grip.updateMatrixWorld(true);
        grip.matrixWorld.decompose(manip.position, manip.quaternion, scale);
        // Grab point slightly in front of the grip, poke point at the tip of the controller.
        manip.position.add(new THREE.Vector3(0, 0, -0.03).applyQuaternion(manip.quaternion));
        manip.tip.set(0, 0, -0.06).applyMatrix4(grip.matrixWorld);
        manip.tipRadius = 0.014;
        const gp = source.gamepad;
        let pressed = false;
        if (gp) {
          const trig = gp.buttons[0] ? gp.buttons[0].value : 0;
          const squeeze = gp.buttons[1] ? gp.buttons[1].value : 0;
          pressed = manip.grab ? (trig > 0.35 || squeeze > 0.35) : (trig > 0.6 || squeeze > 0.6);
          const a = !!(gp.buttons[4] && gp.buttons[4].pressed);
          const b = !!(gp.buttons[5] && gp.buttons[5].pressed);
          manip.buttons.aStarted = a && !manip.buttons.a;
          manip.buttons.bStarted = b && !manip.buttons.b;
          manip.buttons.a = a; manip.buttons.b = b;
          manip.stick.set(gp.axes[2] || 0, gp.axes[3] || 0);
        }
        manip.setGrab(pressed);
      } else {
        visuals.ctrlVisual.visible = false;
        const joints = hand.joints;
        const thumb = joints['thumb-tip'];
        const index = joints['index-finger-tip'];
        const wrist = joints['wrist'];
        const indexProx = joints['index-finger-phalanx-proximal'];
        if (!thumb || !index || !wrist || !thumb.visible || !index.visible) {
          manip.tracked = false;
          manip.history.length = 0;
          visuals.jointMesh.visible = false;
          manip.setGrab(false);
          manip.rayValid = false;
          continue;
        }
        manip.tracked = true;
        hand.updateMatrixWorld(true);
        const pThumb = new THREE.Vector3().setFromMatrixPosition(thumb.matrixWorld);
        const pIndex = new THREE.Vector3().setFromMatrixPosition(index.matrixWorld);
        const pinchDist = pThumb.distanceTo(pIndex);
        const pressed = manip.grab ? pinchDist < PINCH_END : pinchDist < PINCH_START;
        manip.setGrab(pressed);
        manip.position.addVectors(pThumb, pIndex).multiplyScalar(0.5);
        wrist.matrixWorld.decompose(new THREE.Vector3(), manip.quaternion, scale);
        manip.tip.copy(pIndex);
        manip.tipRadius = 0.011;
        manip.stick.set(0, 0);
        manip.buttons.aStarted = manip.buttons.bStarted = false;
        // While pinching, use a stable grab point anchored to the index knuckle
        // so the held object doesn't wobble as fingers move.
        if (indexProx && indexProx.visible) {
          const knuckle = new THREE.Vector3().setFromMatrixPosition(indexProx.matrixWorld);
          manip.position.lerp(knuckle, 0.25);
        }

        // Draw joints
        let n = 0;
        for (const name of HAND_JOINTS) {
          const j = joints[name];
          if (!j || !j.visible) continue;
          const r = (j.jointRadius || 0.008) * (name.endsWith('tip') ? 1.0 : 1.1);
          j.matrixWorld.decompose(scale, new THREE.Quaternion(), new THREE.Vector3());
          m4.makeScale(r, r, r).setPosition(scale);
          visuals.jointMesh.setMatrixAt(n++, m4);
        }
        visuals.jointMesh.count = n;
        visuals.jointMesh.instanceMatrix.needsUpdate = true;
        visuals.jointMesh.visible = n > 0;
        visuals.jointMesh.material.color.setHex(manip.grab ? 0xffc48a : 0xf0d6c2);
      }
      manip.recordHistory(time);
    }
  }
}

/**
 * Desktop fallback: first-person camera with mouse grab, for testing without a headset.
 */
export class DesktopInput {
  constructor(camera, dom) {
    this.camera = camera;
    this.dom = dom;
    this.enabled = false;
    this.manip = new Manipulator('mouse');
    this.manip.mode = 'mouse';
    this.manip.tracked = true;
    this.manip.side = 'right';
    this.manip.tipRadius = 0.02;
    this.manip.setHoldDistance = (d) => {
      this.holdDistance = THREE.MathUtils.clamp(d, 0.25, 2.5);
      this.manip.position.copy(this.manip.rayOrigin).addScaledVector(this.manip.rayDirection, this.holdDistance);
    };
    this.yaw = 0;
    this.pitch = -0.35;
    this.keys = new Set();
    this.mouse = new THREE.Vector2();
    this.looking = false;
    this.holdDistance = 0.6;
    this.raycaster = new THREE.Raycaster();
    this.resetPressed = false;
    this.clicked = false;
    this.pointerDown = false;
    this.mouseDelta = new THREE.Vector2();
    this.position = new THREE.Vector3(0, 1.6, 0.35);

    dom.addEventListener('contextmenu', e => e.preventDefault());
    dom.addEventListener('pointerdown', e => {
      if (!this.enabled) return;
      if (e.button === 2) { this.looking = true; dom.setPointerCapture(e.pointerId); }
      if (e.button === 0) { this.pointerDown = true; this.clicked = true; }
      this.updateMouse(e);
    });
    dom.addEventListener('pointerup', e => {
      if (e.button === 2) this.looking = false;
      if (e.button === 0) this.pointerDown = false;
    });
    dom.addEventListener('pointermove', e => {
      if (!this.enabled) return;
      if (this.looking) {
        this.yaw -= e.movementX * 0.004;
        this.pitch = THREE.MathUtils.clamp(this.pitch - e.movementY * 0.004, -1.4, 1.4);
      }
      this.updateMouse(e);
    });
    dom.addEventListener('wheel', e => {
      if (!this.enabled) return;
      this.holdDistance = THREE.MathUtils.clamp(this.holdDistance - e.deltaY * 0.001, 0.25, 2.5);
    }, { passive: true });
    window.addEventListener('keydown', e => {
      if (!this.enabled) return;
      this.keys.add(e.code);
      if (e.code === 'KeyR') this.resetPressed = true;
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
  }

  updateMouse(e) {
    const rect = this.dom.getBoundingClientRect();
    this.mouse.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  }

  update(dt, time) {
    const cam = this.camera;
    if (!this.enabled) { this.manip.active = false; return; }
    this.manip.active = true;
    // Movement
    const fwd = new THREE.Vector3(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const move = new THREE.Vector3();
    if (this.keys.has('KeyW')) move.add(fwd);
    if (this.keys.has('KeyS')) move.sub(fwd);
    if (this.keys.has('KeyD')) move.add(right);
    if (this.keys.has('KeyA')) move.sub(right);
    if (this.keys.has('KeyE')) move.y += 1;
    if (this.keys.has('KeyQ')) move.y -= 1;
    if (move.lengthSq() > 0) this.position.addScaledVector(move.normalize(), dt * 1.5);
    this.position.y = THREE.MathUtils.clamp(this.position.y, 0.4, 2.4);
    cam.position.copy(this.position);
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    cam.updateMatrixWorld(true);

    this.raycaster.setFromCamera(this.mouse, cam);
    const m = this.manip;
    m.rayOrigin.copy(this.raycaster.ray.origin);
    m.rayDirection.copy(this.raycaster.ray.direction);
    m.rayValid = true;
    m.position.copy(m.rayOrigin).addScaledVector(m.rayDirection, this.holdDistance);
    m.quaternion.copy(cam.quaternion);
    m.tip.copy(m.position);
    m.setGrab(this.pointerDown);
    m.recordHistory(time);
  }

  consumeClick() { const c = this.clicked; this.clicked = false; return c; }
  consumeReset() { const r = this.resetPressed; this.resetPressed = false; return r; }
}
