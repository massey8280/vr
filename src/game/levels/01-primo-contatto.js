// Tutorial: pick up a weight and put it on the pressure plate.
export default {
  id: 'primo-contatto',
  title: 'Primo contatto',
  hint: 'Afferra il cubo (grilletto o pizzico) e appoggialo sulla piastra verde.',
  setup({ props, TABLE }) {
    const z = TABLE.center.z;
    const cube = props.weight({ pos: [-0.35, TABLE.top + 0.06, z + 0.05], mass: 1 });
    const plate = props.plate({ pos: [0.3, TABLE.top, z - 0.05], need: 1 });
    return {
      check: () => ({
        done: plate.active,
        status: plate.active ? 'Piastra attivata!' : `Peso sulla piastra: ${plate.load} / ${plate.need} kg`,
      }),
      solve(t) {
        t.place(cube, [plate.position.x, plate.top + 0.06, plate.position.z]);
      },
    };
  },
};
