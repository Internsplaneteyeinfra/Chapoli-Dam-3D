import React, { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import gsap from 'gsap';
import { DEAD_M, FRL_M, elevFromLiveMcm } from './hydro';

export type CamPreset = 'panorama' | 'spillway' | 'crest' | 'reservoir' | 'aerial';

export const CAM_PRESETS: Record<CamPreset, { pos: [number, number, number]; target: [number, number, number] }> = {
  panorama: { pos: [48, 52, 118], target: [2, 14, 4] },
  spillway: { pos: [18, 28, 72], target: [0, 14, 6] },
  crest: { pos: [-28, 34, 8], target: [12, 22, 1] },
  reservoir: { pos: [8, 70, -150], target: [0, 16, 4] },
  aerial: { pos: [40, 220, 160], target: [0, 8, 0] }
};

const CREST_Y = 23;
const DECK = 0.85;
const PIER_TOP_Y = CREST_Y - DECK;
const SPILLWAY_CREST_Y = 16.8;
const GATE_BAY_X = [-16, -8, 0, 8, 16];
const PIER_X = [-20, -12, -4, 4, 12, 20];
const CLOSED_ANGLE = 0;
const MAX_OPEN_ANGLE = -0.52;
const Y_DEAD = 15.8;
const Y_FRL = 20.3;

function sceneYFromElev(elevM: number) {
  const t = Math.min(1, Math.max(0, (elevM - DEAD_M) / (FRL_M - DEAD_M)));
  return Y_DEAD + t * (Y_FRL - Y_DEAD);
}

const concrete = { color: '#d8cfc0', roughness: 0.78, metalness: 0.04 };
const darkConcrete = { color: '#b7aa98', roughness: 0.84, metalness: 0.03 };
const steel = { color: '#2a3038', roughness: 0.38, metalness: 0.72 };
const hoistYellow = { color: '#e8b931', roughness: 0.42, metalness: 0.35 };
const asphalt = { color: '#2c2c2e', roughness: 0.95 };
const stain = { color: '#7d7568', roughness: 0.92 };

function CameraRig({
  preset,
  controlsRef
}: {
  preset: CamPreset;
  controlsRef: React.MutableRefObject<any>;
}) {
  const { camera } = useThree();
  useEffect(() => {
    const p = CAM_PRESETS[preset];
    const controls = controlsRef.current;
    gsap.to(camera.position, { x: p.pos[0], y: p.pos[1], z: p.pos[2], duration: 1.35, ease: 'power3.inOut' });
    if (controls?.target) {
      gsap.to(controls.target, {
        x: p.target[0],
        y: p.target[1],
        z: p.target[2],
        duration: 1.35,
        ease: 'power3.inOut',
        onUpdate: () => controls.update()
      });
    }
  }, [preset, camera, controlsRef]);
  return null;
}

function SceneFog({ dusk }: { dusk: boolean }) {
  const { scene } = useThree();
  useEffect(() => {
    scene.background = new THREE.Color(dusk ? '#16242e' : '#c7d9e5');
    scene.fog = new THREE.FogExp2(dusk ? 0x16242e : 0xc7d9e5, 0.005);
    return () => {
      scene.fog = null;
    };
  }, [scene, dusk]);
  return null;
}

function OgeeWeir() {
  const geo = useMemo(() => {
    const shape = new THREE.Shape();
    shape.moveTo(-8.5, 0);
    shape.lineTo(14.5, 0);
    shape.quadraticCurveTo(8.5, 2.2, 5.2, SPILLWAY_CREST_Y - 1.5);
    shape.quadraticCurveTo(2.0, SPILLWAY_CREST_Y + 0.3, -2.5, SPILLWAY_CREST_Y);
    shape.lineTo(-8.5, SPILLWAY_CREST_Y - 2.0);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth: 41, bevelEnabled: false });
    g.rotateY(-Math.PI / 2);
    g.translate(20.5, 0, 0);
    return g;
  }, []);
  return (
    <mesh geometry={geo} castShadow receiveShadow>
      <meshStandardMaterial {...darkConcrete} />
    </mesh>
  );
}

function Pier({ x }: { x: number }) {
  const geo = useMemo(() => {
    const shape = new THREE.Shape();
    shape.moveTo(-7.2, 0);
    shape.lineTo(13.2, 0);
    shape.lineTo(11.4, PIER_TOP_Y);
    shape.lineTo(-6.2, PIER_TOP_Y);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth: 1.45, bevelEnabled: false });
    g.rotateY(-Math.PI / 2);
    return g;
  }, []);
  return (
    <group position={[x + 0.725, 0, 0]}>
      <mesh geometry={geo} castShadow receiveShadow>
        <meshStandardMaterial {...concrete} />
      </mesh>
    </group>
  );
}

function RadialGate({ x, openPct }: { x: number; openPct: number }) {
  const angle = THREE.MathUtils.lerp(CLOSED_ANGLE, MAX_OPEN_ANGLE, openPct / 100);
  return (
    <group position={[x, SPILLWAY_CREST_Y + 3.2, 6.4]} rotation={[angle, 0, 0]}>
      <mesh castShadow rotation={[0, Math.PI / 2, Math.PI / 2]}>
        <cylinderGeometry args={[5.6, 5.6, 6.5, 14, 1, true, -0.45, 0.92]} />
        <meshStandardMaterial {...steel} side={THREE.DoubleSide} />
      </mesh>
      {[-2.9, 2.9].map((ax) => (
        <React.Fragment key={ax}>
          <mesh position={[ax, 1.2, -2.7]} rotation={[0.22, 0, 0]}>
            <boxGeometry args={[0.24, 0.28, 5.4]} />
            <meshStandardMaterial {...steel} />
          </mesh>
          <mesh position={[ax, -1.2, -2.7]} rotation={[-0.22, 0, 0]}>
            <boxGeometry args={[0.24, 0.28, 5.4]} />
            <meshStandardMaterial {...steel} />
          </mesh>
        </React.Fragment>
      ))}
      <mesh position={[0, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
        <cylinderGeometry args={[0.22, 0.22, 7.2, 10]} />
        <meshStandardMaterial color="#c9a227" metalness={0.8} roughness={0.3} />
      </mesh>
    </group>
  );
}

const jetVert = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const jetFrag = `
  uniform float uTime;
  uniform float uFlow;
  varying vec2 vUv;
  void main() {
    if (uFlow <= 0.005) discard;
    float yScroll = vUv.y - uTime * 4.2;
    float n1 = sin(vUv.x * 36.0 + yScroll * 18.0) * 0.5 + 0.5;
    float n2 = sin(vUv.x * 72.0 - yScroll * 28.0 + 1.7) * 0.5 + 0.5;
    float n3 = fract(sin(dot(vUv + uTime * 0.07, vec2(12.9898, 78.233))) * 43758.5453);
    float churn = n1 * 0.45 + n2 * 0.35 + n3 * 0.2;
    float edge = smoothstep(0.0, 0.1, vUv.x) * smoothstep(1.0, 0.9, vUv.x);
    float foam = clamp(churn * (0.4 + uFlow * 0.55) + smoothstep(0.28, 0.0, vUv.y) * 0.9, 0.0, 1.0);
    vec3 col = mix(vec3(0.28, 0.55, 0.62), vec3(0.96, 0.98, 1.0), foam);
    float alpha = edge * clamp(0.55 + uFlow * 0.42 + foam * 0.2, 0.0, 0.98);
    gl_FragColor = vec4(col, alpha);
  }
`;

const waterVert = `
  uniform float uTime;
  varying vec2 vUv;
  varying float vChop;
  void main() {
    vUv = uv;
    vec3 p = position;
    vChop = sin(p.x * 1.4 + p.z * 0.25 + uTime * 0.35) * 0.028
          + cos(p.z * 1.8 - p.x * 0.2 - uTime * 0.28) * 0.018;
    p.y += vChop;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }
`;

const waterFrag = `
  uniform float uTime;
  uniform float uDusk;
  uniform float uAgitate;
  varying vec2 vUv;
  varying float vChop;
  void main() {
    float n = sin(vUv.x * 40.0 + uTime * 0.8) * 0.5 + 0.5;
    vec3 deep = mix(vec3(0.05, 0.22, 0.28), vec3(0.05, 0.10, 0.18), uDusk);
    vec3 mid = mix(vec3(0.12, 0.42, 0.48), vec3(0.12, 0.18, 0.28), uDusk);
    vec3 sky = mix(vec3(0.72, 0.86, 0.92), vec3(0.42, 0.32, 0.30), uDusk);
    vec3 col = mix(deep, mid, n);
    float spec = pow(smoothstep(0.62, 0.96, n + vChop * 2.5), 6.0);
    col = mix(col, sky, spec * 0.55);
    col = mix(col, vec3(0.92, 0.96, 1.0), uAgitate * 0.35 * (1.0 - vUv.y));
    gl_FragColor = vec4(col, 0.92);
  }
`;

function JetSheet({ x, flow }: { x: number; flow: number }) {
  const mat = useRef<THREE.ShaderMaterial>(null);
  const geo = useMemo(() => {
    const g = new THREE.PlaneGeometry(6.85, 1, 16, 28);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = 0.5 - pos.getY(i);
      const y = (SPILLWAY_CREST_Y + 0.25) * (1 - Math.pow(t, 1.25)) + 2.45 * Math.pow(t, 1.25);
      const z = 3.25 + t * 10.6 + Math.sin(t * Math.PI) * 2.35;
      pos.setY(i, y);
      pos.setZ(i, z);
    }
    g.computeVertexNormals();
    return g;
  }, []);
  useFrame(({ clock }) => {
    if (!mat.current) return;
    mat.current.uniforms.uTime.value = clock.elapsedTime;
    mat.current.uniforms.uFlow.value = flow;
  });
  if (flow <= 0.005) return null;
  return (
    <mesh geometry={geo} position={[x, 0, 0]}>
      <shaderMaterial
        ref={mat}
        transparent
        depthWrite={false}
        side={THREE.DoubleSide}
        uniforms={{ uTime: { value: 0 }, uFlow: { value: flow } }}
        vertexShader={jetVert}
        fragmentShader={jetFrag}
      />
    </mesh>
  );
}

function FoamSpray({ intensity }: { intensity: number }) {
  const ref = useRef<THREE.Points>(null);
  const { positions, seeds } = useMemo(() => {
    const n = 420;
    const positions = new Float32Array(n * 3);
    const seeds = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 38;
      positions[i * 3 + 1] = 2.6 + Math.random() * 3.2;
      positions[i * 3 + 2] = 13 + Math.random() * 10;
      seeds[i] = Math.random();
    }
    return { positions, seeds };
  }, []);
  useFrame(({ clock }) => {
    const mesh = ref.current;
    if (!mesh) return;
    const arr = mesh.geometry.attributes.position.array as Float32Array;
    const t = clock.elapsedTime;
    for (let i = 0; i < seeds.length; i++) {
      arr[i * 3 + 1] = 2.5 + Math.abs(Math.sin(t * 3.2 + seeds[i] * 12.0)) * (1.4 + intensity * 2.4);
    }
    mesh.geometry.attributes.position.needsUpdate = true;
  });
  if (intensity < 0.02) return null;
  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" count={positions.length / 3} array={positions} itemSize={3} />
      </bufferGeometry>
      <pointsMaterial color="#f4fbff" size={0.28} transparent opacity={0.55 * Math.min(1, intensity)} depthWrite={false} />
    </points>
  );
}

function ReservoirWater({ liveMcm, dusk, agitate }: { liveMcm: number; dusk: boolean; agitate: number }) {
  const mat = useRef<THREE.ShaderMaterial>(null);
  const y = sceneYFromElev(elevFromLiveMcm(liveMcm));
  useFrame(({ clock }) => {
    if (!mat.current) return;
    mat.current.uniforms.uTime.value = clock.elapsedTime;
    mat.current.uniforms.uDusk.value = dusk ? 1 : 0;
    mat.current.uniforms.uAgitate.value = agitate;
  });
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, y, -90]}>
        <planeGeometry args={[220, 180, 80, 60]} />
        <shaderMaterial
          ref={mat}
          transparent
          uniforms={{ uTime: { value: 0 }, uDusk: { value: dusk ? 1 : 0 }, uAgitate: { value: 0 } }}
          vertexShader={waterVert}
          fragmentShader={waterFrag}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 2.35, 28]}>
        <planeGeometry args={[70, 42, 40, 24]} />
        <shaderMaterial
          transparent
          uniforms={{ uTime: { value: 0 }, uDusk: { value: dusk ? 1 : 0 }, uAgitate: { value: agitate } }}
          vertexShader={waterVert}
          fragmentShader={waterFrag}
        />
      </mesh>
    </group>
  );
}

function Embankments() {
  return (
    <group>
      <mesh position={[-62, 7, -6]} rotation={[0, 0.1, 0.05]} receiveShadow>
        <boxGeometry args={[36, 16, 48]} />
        <meshStandardMaterial color="#6a5644" roughness={0.95} />
      </mesh>
      <mesh position={[64, 8, -4]} rotation={[0, -0.12, -0.04]} receiveShadow>
        <boxGeometry args={[38, 18, 52]} />
        <meshStandardMaterial color="#5a4a3a" roughness={0.95} />
      </mesh>
    </group>
  );
}

function IntakeTower() {
  return (
    <group position={[28, 0, 0.5]}>
      <mesh position={[0, CREST_Y + 6, 0]} castShadow>
        <boxGeometry args={[3.2, 14, 3.2]} />
        <meshStandardMaterial {...concrete} />
      </mesh>
      {[4, 7, 10].map((y) =>
        [-0.7, 0.7].map((x) => (
          <mesh key={`${y}-${x}`} position={[x, CREST_Y + y, 1.62]}>
            <boxGeometry args={[0.7, 0.9, 0.08]} />
            <meshStandardMaterial color="#1e3a4c" emissive="#3b82a8" emissiveIntensity={0.25} />
          </mesh>
        ))
      )}
      <mesh position={[1.7, 5.2, 2.2]} castShadow>
        <boxGeometry args={[5.4, 3.4, 4.6]} />
        <meshStandardMaterial color="#d6d3d1" roughness={0.8} />
      </mesh>
    </group>
  );
}

function SpillwayStructure({
  gatePcts,
  gateFlows
}: {
  gatePcts: number[];
  gateFlows: number[];
}) {
  return (
    <group>
      <OgeeWeir />
      {PIER_X.map((x) => (
        <Pier key={x} x={x} />
      ))}
      {GATE_BAY_X.map((x) => (
        <mesh key={`hoist-${x}`} position={[x, CREST_Y + 1.15, 1.4]} castShadow>
          <boxGeometry args={[2.4, 1.7, 3.1]} />
          <meshStandardMaterial {...hoistYellow} />
        </mesh>
      ))}
      <mesh position={[0, CREST_Y - DECK * 0.5, 0.2]} castShadow receiveShadow>
        <boxGeometry args={[43, DECK, 8.2]} />
        <meshStandardMaterial {...concrete} />
      </mesh>
      <mesh position={[0, CREST_Y + 0.1, 0.2]}>
        <boxGeometry args={[43, 0.2, 7.2]} />
        <meshStandardMaterial {...asphalt} />
      </mesh>
      <mesh position={[0, SPILLWAY_CREST_Y + 3.4, 7.8]}>
        <boxGeometry args={[41, 1.25, 1.6]} />
        <meshStandardMaterial {...steel} />
      </mesh>
      {GATE_BAY_X.map((x, i) => (
        <RadialGate key={x} x={x} openPct={gatePcts[i] ?? 0} />
      ))}
      {GATE_BAY_X.map((x, i) =>
        (gateFlows[i] ?? 0) > 0.5 ? null : (
          <mesh key={`stain-${x}`} position={[x, 9.2, 7.4]} rotation={[-0.72, 0, 0]}>
            <planeGeometry args={[6.4, 16]} />
            <meshStandardMaterial {...stain} transparent opacity={0.35} side={THREE.DoubleSide} />
          </mesh>
        )
      )}
      <mesh position={[0, 1.15, 18]} receiveShadow>
        <boxGeometry args={[48, 2.3, 22]} />
        <meshStandardMaterial {...darkConcrete} />
      </mesh>
      <mesh position={[-22, 3.4, 16]} receiveShadow>
        <boxGeometry args={[1.4, 4.8, 20]} />
        <meshStandardMaterial {...concrete} />
      </mesh>
      <mesh position={[22, 3.4, 16]} receiveShadow>
        <boxGeometry args={[1.4, 4.8, 20]} />
        <meshStandardMaterial {...concrete} />
      </mesh>
      <IntakeTower />
      <Embankments />
    </group>
  );
}

export function SpillwayCanvas({
  dusk,
  camPreset,
  liveMcm,
  gatePcts,
  gateFlows
}: {
  dusk: boolean;
  camPreset: CamPreset;
  liveMcm: number;
  gatePcts: number[];
  gateFlows: number[];
}) {
  const controlsRef = useRef<any>(null);
  const start = CAM_PRESETS.spillway;
  const totalQ = gateFlows.reduce((a, b) => a + b, 0);
  const agitate = Math.min(1, totalQ / 250);

  return (
    <Canvas
      shadows
      dpr={[1, 1.6]}
      gl={{ antialias: true, alpha: false }}
      camera={{ position: start.pos, fov: 42, near: 0.4, far: 1400 }}
      style={{ position: 'absolute', inset: 0 }}
    >
      <SceneFog dusk={dusk} />
      <ambientLight color={dusk ? '#1a2836' : '#cfd8e3'} intensity={dusk ? 0.6 : 0.92} />
      <directionalLight
        color={dusk ? '#ffaa66' : '#fff6e5'}
        intensity={dusk ? 1.2 : 1.25}
        position={[-50, 35, 60]}
        castShadow
        shadow-mapSize-width={1024}
        shadow-mapSize-height={1024}
      />
      <directionalLight color={dusk ? '#ffc58a' : '#ffffff'} intensity={0.45} position={[40, 28, 30]} />
      <hemisphereLight args={[dusk ? '#3a4a5c' : '#dbeafe', '#3d3428', dusk ? 0.35 : 0.55]} />
      <OrbitControls ref={controlsRef} makeDefault target={start.target} enableDamping maxPolarAngle={Math.PI / 2.05} minDistance={12} maxDistance={420} />
      <CameraRig preset={camPreset} controlsRef={controlsRef} />
      <SpillwayStructure gatePcts={gatePcts} gateFlows={gateFlows} />
      {GATE_BAY_X.map((x, i) => (
        <JetSheet key={x} x={x} flow={Math.min(1, (gateFlows[i] ?? 0) / 92.5)} />
      ))}
      <FoamSpray intensity={agitate} />
      <ReservoirWater liveMcm={liveMcm} dusk={dusk} agitate={agitate} />
    </Canvas>
  );
}
