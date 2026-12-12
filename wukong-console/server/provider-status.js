'use strict';

const state = {
  ready: null,
  model: '',
  voice: '',
  code: '',
  message: '',
  at: 0,
  failures: 0,
  successes: 0,
};

function set(patch) {
  Object.assign(state, patch, { at: Date.now() });
  if (patch && patch.ready === true && patch.code === '') {
    state.successes += 1;
  }
  if (patch && patch.ready === false && patch.code) {
    state.failures += 1;
  }
}

function get() {
  return { ...state };
}

module.exports = { set, get };
