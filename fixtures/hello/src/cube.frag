// A string that would end an inlined script if the build didn't escape it: </script>
varying vec3 vNormal;
void main() {
  vec3 n = normalize(vNormal);
  gl_FragColor = vec4(0.5 + 0.5 * n, 1.0);
}
