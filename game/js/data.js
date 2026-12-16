// All tuning numbers and content. Pure data, no logic.
// SAMPLE GAME: replace with your own game's data.

export const RULES = {
  lanes: 5,
  hearts: 3,
  startWindow: 1.4, // seconds the slime stays in a lane at first
  minWindow: 0.3,
  speedUp: 0.97, // window multiplier after every smack
  gap: 0.5, // pause between slimes
};

// The look of the play area (canvas backdrop).
export const THEME = {
  sky: ['#1b1631', '#2e2347', '#53365c', '#8c4f63', '#d27b5f'],
  far: '#2b2240', mid: '#22303a', ground: '#3b4a2c', ground2: '#2c3822', road: '#6a5a40',
};

// Which way each sprite PNG looks: 'left', 'right' or 'front'. Atlas sprites
// face all sorts of ways, so check each one by eye when you add or swap it.
// Characters must look at what they fight: draw with mustFlip (scene.js).
export const FACING = {
  slime: 'front',
};

// True when a sprite must be mirrored to look the way it should ('left' or 'right').
export function mustFlip(facing, want) {
  return (facing === 'left' || facing === 'right') && facing !== want;
}
