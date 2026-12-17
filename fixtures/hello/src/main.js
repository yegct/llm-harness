// Harness test fixture: the smallest demo that meets the test contract.
// Used only to test the harness itself; never part of a project.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { makeCube } from './cube.js';

const params = new URLSearchParams(location.search);
const underHarness = params.get('harness') === '1';

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); // phones report 3
renderer.setSize(window.innerWidth, window.innerHeight);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x203050);
const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 100);
camera.position.set(3, 2, 4);
new OrbitControls(camera, renderer.domElement);
scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 2));

const cube = makeCube();
scene.add(cube);

let simTime = 0;
function advance(seconds) {
  simTime += seconds;
  cube.rotation.y = simTime * 0.5;
}

window.__demo = {
  ready: false,
  frame: 0,
  step(seconds) { advance(seconds); },
  // Fixture-only extras for probes.
  rotation: () => cube.rotation.y,
  cameraDistance: () => camera.position.length(),
  cameraAzimuth: () => Math.atan2(camera.position.x, camera.position.z),
  touches: 0, // touch pointers that went down (taps, swipes, pinches)
  size: () => [innerWidth, innerHeight],
};
addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') window.__demo.touches++; });

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

let last = performance.now();
function frame(now) {
  // Under the harness, simulated time moves only through step().
  if (!underHarness) advance(Math.min(0.1, (now - last) / 1000));
  last = now;
  renderer.render(scene, camera);
  window.__demo.frame++;
  window.__demo.ready = true;
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
