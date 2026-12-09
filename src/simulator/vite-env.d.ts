declare module '@dam-config' {
  const value: import('./types').DamConfig;
  export default value;
}

import type { DamScene } from './DamScene';

declare global {
  interface Window {
    __damScene?: DamScene;
  }
}

export {};

