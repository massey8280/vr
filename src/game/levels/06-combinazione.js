// Mass logic: three pressure plates, each wants an EXACT mass. With weights
// 1, 2, 2, 4, 5 kg there is only one way to light all three at once
// (3 = 1+2, 5 = 5, 6 = 4+2): the tempting 6 = 5+1 leaves no way to make 3.
export default {
  id: 'combinazione',
  title: 'Combinazione',
  goal: 'Metti il peso esatto su ogni piastra: 3, 5 e 6 kg.',
  hint: 'Puoi impilare più pesi sulla stessa piastra: contano tutti. Le tre piastre devono essere giuste nello stesso momento.',
  hint2: 'La tentazione è 6 = 5 + 1, ma poi il 3 non si fa più. Prova 3 = 1 + 2, 5 = 5 e 6 = 4 + 2.',
  stars: [50, 140],
  setup({ props, TABLE, COLORS }) {
    const top = TABLE.top;
    const plateZ = TABLE.center.z - 0.1; // back half of the table, still within easy reach
    const rowZ = TABLE.center.z + 0.22; // weights in the front row
    const targets = [3, 5, 6];
    const xs = [-0.42, 0, 0.42]; // 0.42 m apart: detection areas (0.24 m) never overlap
    const plates = targets.map((kg, i) => {
      const plate = props.plate({ pos: [xs[i], top, plateZ], size: [0.2, 0.2], need: kg, maxMass: kg, label: false });
      props.label(`${kg} kg esatti`, { pos: [xs[i], top + 0.0205, plateZ + 0.135], rot: [-Math.PI / 2, 0, 0], width: 0.15, height: 0.035, bg: 'rgba(14,18,28,0.85)' });
      // Upright sign behind the plate.
      props.solid({ pos: [xs[i], top + 0.04, plateZ - 0.15], size: [0.02, 0.08, 0.02], color: COLORS.metal });
      props.label(`= ${kg} kg`, { pos: [xs[i], top + 0.11, plateZ - 0.15], rot: [-0.25, 0, 0], width: 0.17, height: 0.07, color: '#ffe08a' });
      return plate;
    });
    // Over-loaded plates glow red, satisfied ones green.
    props.every(() => {
      for (const p of plates) p.mesh.material.emissive.setHex(p.load > p.maxMass + 1e-6 ? COLORS.red : COLORS.green);
    });

    const masses = [1, 2, 4, 2, 5];
    const wx = [-0.48, -0.25, 0, 0.24, 0.48];
    const weights = masses.map((m, i) => {
      const s = 0.08 + 0.02 * Math.cbrt(m);
      return props.weight({ pos: [wx[i], top + s / 2 + 0.002, rowZ], mass: m, color: m === 5 ? COLORS.blue : null });
    });
    const [w1, w2a, w4, w2b, w5] = weights;

    // Static bodies get their position after construction, so their cached
    // broadphase AABB is still the one computed at the origin: refresh it once
    // so SAPBroadphase sorts them correctly (see engine notes).
    for (const b of props.physics.world.bodies) { b.aabbNeedsUpdate = true; b.updateAABB(); }

    return {
      check() {
        const done = plates.every(p => p.active);
        const parts = plates.map(p => `${p.load}/${p.need}${p.active ? ' ✓' : (p.load > p.maxMass + 1e-6 ? ' troppo!' : '')}`);
        return { done, status: done ? 'Combinazione trovata!' : 'Piastre: ' + parts.join('  ·  ') };
      },
      async solve(t) {
        const s = (e) => e.size[1];
        const on = (plate, e, stackH = 0) => t.place(e, [plate.position.x, plate.top + stackH + s(e) / 2 + 0.003, plate.position.z]);
        const [p3, p5, p6] = plates;
        on(p3, w2a); await t.wait(0.6);
        on(p3, w1, s(w2a)); await t.wait(0.6);
        on(p5, w5); await t.wait(0.6);
        on(p6, w4); await t.wait(0.6);
        on(p6, w2b, s(w4)); await t.wait(0.6);
      },
    };
  },
};
