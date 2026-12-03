import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

let loader: GLTFLoader | null = null;
let meshoptReady: Promise<boolean> | null = null;

function ensureMeshopt() {
  if (!meshoptReady) {
    meshoptReady = Promise.resolve(MeshoptDecoder.ready).then(
      () => true,
      (err) => {
        console.warn('[gltf] MeshoptDecoder ready failed', err?.message || err);
        return false;
      }
    );
  }
  return meshoptReady;
}

export function getGltfLoader(): GLTFLoader {
  if (loader) return loader;
  loader = new GLTFLoader();
  try {
    loader.setMeshoptDecoder(MeshoptDecoder);
    void ensureMeshopt();
  } catch (err) {
    console.warn('[gltf] MeshoptDecoder unavailable', err);
  }
  return loader;
}

export async function loadGltf(url: string): Promise<GLTF> {
  await ensureMeshopt();
  return getGltfLoader().loadAsync(url);
}
