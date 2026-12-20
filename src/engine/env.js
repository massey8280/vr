import * as THREE from 'three';
import { RoomEnvironment } from '../../lib/addons/RoomEnvironment.js';

/**
 * Image-based lighting + colour grading for the lab.
 *
 * Builds a small procedural "room" (three's RoomEnvironment), tints its area
 * lights (cool daylight from the windows on the left, warm lamps elsewhere)
 * and pre-filters it ONCE with PMREMGenerator into scene.environment. PBR and
 * Lambert materials then pick up soft, directional ambient light and believable
 * reflections for the cost of a texture lookup — no extra real-time lights.
 *
 * Safe to call before an XR session starts; if anything fails we just keep
 * the hemisphere light.
 */
export function setupEnvironment(renderer, scene, { intensity = 0.15, exposure = 1.0 } = {}) {
  try {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    // Tint: walls warm, lights by direction. RoomEnvironment's x axis matches ours.
    room.traverse((o) => {
      if (!o.isMesh) return;
      const m = o.material;
      if (m.emissive && m.emissiveIntensity > 1) {
        const p = o.position;
        if (p.x < -10) m.emissive.setHex(0xcfe2ff);       // windows (left)
        else if (p.y > 19) m.emissive.setHex(0xfff0dc);   // ceiling
        else m.emissive.setHex(0xffd9a8);                 // warm lamps
      } else if (m.side === THREE.BackSide) {
        m.color.setHex(0xd9ccb4);                         // plaster walls
      } else if (m.color) {
        m.color.setHex(0x8a6a50);                         // furniture
      }
    });
    const rt = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    scene.environment = rt.texture;
    scene.environmentIntensity = intensity;
  } catch (e) {
    console.warn('Ambiente IBL non disponibile:', e);
  }
  renderer.toneMappingExposure = exposure;
  // Warm dark haze for the far corners (main.js keeps these Color objects).
  if (scene.background && scene.background.isColor) scene.background.setHex(0x1e1812);
  if (scene.fog) scene.fog.color.setHex(0x2a221a);
}
