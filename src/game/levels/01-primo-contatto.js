// Tutorial: pick up a weight and put it on the pressure plate.
import * as THREE from 'three';

/** Flat arrow lying on the table, from (x0,z0) to (x1,z1). One draw call. */
function floorArrow(THREE_, { from, to, y, color, width = 0.035, head = 0.07, opacity = 0.55 }) {
  const dx = to[0] - from[0], dz = to[1] - from[1];
  const len = Math.hypot(dx, dz);
  const s = new THREE_.Shape();
  const hw = width / 2, hl = Math.min(head, len * 0.5);
  s.moveTo(0, -hw); s.lineTo(len - hl, -hw); s.lineTo(len - hl, -hw * 2.4); s.lineTo(len, 0);
  s.lineTo(len - hl, hw * 2.4); s.lineTo(len - hl, hw); s.lineTo(0, hw); s.closePath();
  const geo = new THREE_.ShapeGeometry(s);
  geo.rotateX(-Math.PI / 2); // shape y -> -z
  const m = new THREE_.Mesh(geo, new THREE_.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
  m.position.set(from[0], y, from[1]);
  m.rotation.y = Math.atan2(-dz, dx);
  return m;
}

export default {
  id: 'primo-contatto',
  title: 'Primo contatto',
  goal: 'Appoggia il cubo giallo sulla piastra verde.',
  hint: 'Avvicina la mano al cubo (o puntalo da lontano) e stringi il grilletto, oppure pizzica con le dita. Poi portalo sulla piastra.',
  hint2: 'Tieni premuto finché il cubo è sopra la piastra verde, poi lascia la presa: il cubo deve restare fermo sopra la piastra.',
  stars: [20, 60],
  setup({ props, TABLE, COLORS }) {
    const top = TABLE.top;
    const z = TABLE.center.z + 0.02;
    const cube = props.weight({ pos: [-0.3, top + 0.05, z], mass: 1 });
    const plate = props.plate({ pos: [0.25, top, z], size: [0.22, 0.22], need: 1 });
    // Arrow from the cube to the plate, plus big upright signs.
    props.decor(floorArrow(THREE, { from: [-0.22, z], to: [0.11, z], y: top + 0.002, color: COLORS.green }));
    props.label('Prendimi', { pos: [-0.3, top + 0.17, z], width: 0.16, height: 0.045 });
    props.label('Piastra', { pos: [0.25, top + 0.12, z - 0.14], width: 0.16, height: 0.045, color: '#7fe3a8' });
    return {
      check: () => ({
        done: plate.active,
        status: plate.active ? 'Piastra attivata!' : (cube.held ? 'Ora portalo sulla piastra e lascialo' : `Peso sulla piastra: ${plate.load} / ${plate.need} kg`),
      }),
      solve(t) {
        t.place(cube, [plate.position.x, plate.top + 0.06, plate.position.z]);
      },
    };
  },
};
