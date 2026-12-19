// Level order. Each level module exports { id, title, hint, setup(ctx) }.
// setup() builds the level with ctx.props and returns
//   { check(): { done, status }, update?(dt), solve?(tools) }
import primoContatto from './01-primo-contatto.js';
import canestro from './02-canestro.js';

export const LEVELS = [
  primoContatto,
  canestro,
];
