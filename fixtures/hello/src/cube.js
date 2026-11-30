import * as THREE from 'three';
import fragmentShader from './cube.frag';

const vertexShader = /* glsl */ `
varying vec3 vNormal;
void main() {
  vNormal = normalMatrix * normal;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

export function makeCube() {
  const material = new THREE.ShaderMaterial({ vertexShader, fragmentShader });
  return new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.5, 1.5), material);
}
