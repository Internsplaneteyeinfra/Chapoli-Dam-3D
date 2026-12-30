/* The reservoir surface: moving wind waves with sky reflection and sun glitter. The waves are
   shading only, so the surface stays level and the shoreline stays where the terrain puts it. */
import * as THREE from 'three';

export function createLakeMaterial(sun: THREE.Vector3) {
  return new THREE.ShaderMaterial({
    transparent: true,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
      time: { value: 0 },
      light: { value: 1 },
      sunDirection: { value: sun.clone().normalize() },
      deep: { value: new THREE.Color('#1d5a8c') },
      shallow: { value: new THREE.Color('#2f7fb4') },
      sky: { value: new THREE.Color('#bfe0f4') }
    }]),
    vertexShader: `
      varying vec3 vWorld;
      #include <fog_pars_vertex>
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz;
        vec4 mvPosition = viewMatrix * world;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform float time, light;
      uniform vec3 sunDirection, deep, shallow, sky;
      varying vec3 vWorld;
      #include <fog_pars_fragment>

      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      // Value noise with its slope: (height, d/dx, d/dy)
      vec3 noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
        float a = hash(i), b = hash(i + vec2(1.0, 0.0)), c = hash(i + vec2(0.0, 1.0)), d = hash(i + 1.0);
        return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
          du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
      }

      void main() {
        vec2 ground = vWorld.xz;
        float pixel = max(length(fwidth(ground)), 0.001);
        vec2 slope = vec2(0.0);
        float height = 0.0;
        // Wind from the west: long swells down to ripples, each fading out before it could shimmer
        for (int i = 0; i < 4; i++) {
          float size = i == 0 ? 90.0 : i == 1 ? 34.0 : i == 2 ? 13.0 : 5.0;
          float angle = float(i) * 0.9 - 1.2;
          mat2 turn = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
          vec2 stretch = vec2(1.0, 0.45); // crests longer than they are wide
          vec2 p = (turn * ground) / size * stretch.yx - vec2(0.0, time * (0.9 / sqrt(size / 5.0)));
          float seen = 1.0 - smoothstep(size * 0.12, size * 0.55, pixel);
          vec3 n = noise(p);
          height += (n.x - 0.5) * seen * (i < 2 ? 0.6 : 0.35);
          slope += (transpose(turn) * (n.yz * stretch.yx)) * seen * (i == 0 ? 0.06 : i == 1 ? 0.11 : 0.12);
        }
        vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
        vec3 view = normalize(cameraPosition - vWorld);
        float fresnel = pow(1.0 - clamp(dot(view, normal), 0.0, 1.0), 3.0);
        vec3 colour = mix(deep, shallow, clamp(0.5 + height, 0.0, 1.0));
        colour = mix(colour, sky, clamp(fresnel * 0.65, 0.0, 0.7));
        float glint = pow(max(dot(reflect(-sunDirection, normal), view), 0.0), 90.0);
        colour += vec3(1.0, 0.96, 0.86) * glint * 0.35;
        // Pale crests, so the waves read from a distance too
        colour += vec3(0.07, 0.09, 0.1) * smoothstep(0.2, 0.6, height);
        gl_FragColor = vec4(colour * light, 0.95);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`
  });
}
