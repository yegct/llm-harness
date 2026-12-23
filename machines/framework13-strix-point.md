---
hostnames: laptop-linux
chromium_flags: --use-gl=angle --use-angle=gl-egl --ignore-gpu-blocklist
three_checked: r187
---
# Machine profile: Framework 13, AMD Ryzen AI HX 370 (Strix Point)

Facts about this machine, learnt the hard way. They apply to every project.
This file is maintained by the person who owns the harness; sessions read it
but never change it. If you discover a new machine fact, record it in your
project's `LESSONS.md` and mention it in your notes, so the owner can add it
here.

## Hardware and software

- GPU: AMD Radeon 890M (integrated, RDNA 3.5), shared memory.
- Linux Mint 22.3; Mesa radeonsi OpenGL driver.
- The demo is checked in headless Chromium through ANGLE on OpenGL ES:
  renderer string "ANGLE (AMD, AMD Radeon 890M Graphics (radeonsi gfx1150
  ...), OpenGL ES 3.2)". WebGL 2 is available; WebGPU is not (and not used).
- Only these Chromium flags render on the GPU here:
  `--use-gl=angle --use-angle=gl-egl --ignore-gpu-blocklist` (with Playwright's
  own Chromium). The harness adds them itself.

## What works on this driver (verified)

- **Float and half-float textures and render targets work.**
  `OES_texture_float_linear` and `EXT_color_buffer_float` are available;
  `R8`, `R32F`, `RGBA16F` and `RGBA32F` textures sample correctly with
  nearest and linear filtering, and a `HalfFloatType` render target can be
  rendered into and sampled. `EffectComposer`'s half-float targets and
  transmission are fine. A multisampled half-float target
  (`samples: 4`, `HalfFloatType`) renders and resolves correctly: edges get
  intermediate coverage values, and values above 1 survive.
- **Writes into a half-float target truncate towards zero; they do not
  round.** An increment smaller than one whole half-float step of the stored
  value is lost every time, and larger ones are cut down. The step is
  2^-14 (about 6e-5) for values from 0.0625 to 0.125, and 2^-10 (about
  1e-3) from 1 to 2. Measured: a value of 0.1, ping-ponged 1000 times with
  +2e-5 or +5e-5 per pass, stays at 0.09998; with +1e-4 per pass it stops
  at 0.125 instead of reaching 0.2. A simulation that accumulates small
  steps then freezes as if the shader were dead. Use `FloatType` for such
  state; with it the same runs reach 0.12, 0.15 and 0.2.
- Vertex texture fetch works (32 vertex texture units): `THREE.Points`
  positioned by sampling a float state texture in the vertex shader render
  correctly, and additive blending adds up as expected. 1200 additive point
  sprites cost nothing measurable at 8 px and under 0.2 ms a frame at
  64 px (1920x1200).
- A single-channel texture (`RedFormat`) holds its value in `.r` only:
  `.g` and `.b` read 0 and `.a` reads 1. A shader that reads another
  channel sees zero; that is WebGL, not a driver fault. A `DataTexture`
  without `needsUpdate = true` also samples as black.
- Shadows: `PCFShadowMap` renders correctly under ANGLE.
- Anisotropic filtering: `renderer.capabilities.getMaxAnisotropy()` returns
  a usable value, and a repeating mipmapped texture at max anisotropy stays
  clean at grazing angles, so distant tiling patterns are safe.

## three.js r187 defaults that matter (checked in the r187 source)

- `renderer.outputColorSpace` is `THREE.SRGBColorSpace`; colour management is
  on (`THREE.ColorManagement.enabled = true`), so colours given to
  `THREE.Color` in hex or CSS are treated as sRGB and converted.
- **Textures default to `NoColorSpace`.** Colour textures (anything that is a
  picture, including canvas textures) need
  `texture.colorSpace = THREE.SRGBColorSpace`; data textures (heights,
  normals, masks) stay as they are.
- `renderer.toneMapping` is `THREE.NoToneMapping` (exposure 1.0). Bright
  lighting clips rather than rolls off unless you choose a tone mapping, for
  example `THREE.ACESFilmicToneMapping` or `THREE.AgXToneMapping`.
- `ACESFilmicToneMapping` darkens deep shadows and lifts mid-tones compared
  with no tone mapping: linear 0.01 grey shows as about 8/255 instead of
  26/255, linear 0.18 as 0.50 instead of 0.46 (sRGB).
- **A flat `scene.background` colour and the fog colour are not tone
  mapped.** Both reach the canvas as exactly their hex, whatever
  `toneMapping` and `toneMappingExposure` are: the background becomes the
  clear colour, and `fog_fragment` (linear `Fog` and `FogExp2` alike) blends
  after tone mapping and colour-space conversion. Fog does not touch the
  background, so set the fog colour to the background's hex for a seamless
  horizon. This holds when rendering straight to the canvas; into a render
  target (for example with `EffectComposer`) both are in linear working
  space and are tone mapped later, like everything else.
- Shadows are off by default: set `renderer.shadowMap.enabled = true`, and
  `castShadow` / `receiveShadow` per object and light. The default type is
  `PCFShadowMap`; `PCFSoftShadowMap` has been removed and falls back to
  `PCFShadowMap` with a warning.
- A `ShaderMaterial` writes its output as-is. Every non-raw
  `ShaderMaterial` gets `linearToOutputTexel()` defined in its fragment
  prefix, so a shader that computes linear colour should end with
  `#include <colorspace_fragment>` (with `#include <tonemapping_fragment>`
  before it if you use tone mapping), as three.js's own shaders do. Into a
  render target the function is a no-op, so the same shader works under
  `EffectComposer`. `RawShaderMaterial` gets neither.
- `OrbitControls` calls `update()` at the end of its constructor, which
  keeps the camera's position but turns it to face `controls.target` (the
  origin by default). Set `controls.target` and call `controls.update()`
  after construction rather than aiming the camera beforehand. With
  `enableDamping`, leftover rotation and pan decay only inside `update()`
  (by `1 - dampingFactor` per call), so pausing `update()` freezes drag
  inertia, and it carries on when `update()` resumes. `reset()` doesn't
  clear that leftover either: it restores the saved position and target,
  then the next updates keep turning the camera away from them. `update()`
  also clamps the distance to `minDistance` and `maxDistance`, so a camera
  placed closer than `minDistance` is pushed back along its line of sight.
- Light intensities are physical units: a `MeshStandardMaterial` diffuse
  response is albedo * irradiance / pi (no legacy-lights scaling), where a
  directional light gives irradiance NdotL * intensity and a hemisphere
  light its sky/ground mix. Moderate intensities (hemisphere ~1.0 plus
  directional ~1.5) render bright grey, not clipped white.
- **Without an environment map, metals get nothing from hemisphere or
  ambient light.** Those lights add only to the diffuse part, which is
  albedo * (1 - metalness), and a metal's colour lives in its specular
  part, which only direct lights and `scene.environment` (or `envMap`)
  feed. A metalness 1 sphere lit only by a hemisphere and an ambient light
  renders pure black. With a directional light as well it shows only that
  light's highlight. Measured, brass `0xc9a43a`, roughness 0.35,
  hemisphere 1.0 + directional 1.5, no environment: the sphere's mean
  colour is 130/106/38 at metalness 0, 94/76/24 at 0.6 and 43/34/9 at 1.
  In a scene lit only by lights, use a partial metalness (about 0.6 keeps
  some diffuse colour) or give the scene an environment. With
  `RoomEnvironment` through `PMREMGenerator`, the metalness 1 sphere's mean
  is 185/157/68.
- **`LatheGeometry` faces the side to the right of the profile's
  direction**, taking x as the radius and y as up. Its normal for each
  segment is (dy, -dx), and the triangles wind the same way. Give the
  points bottom to top up an outer wall, inwards across a top and outwards
  across a bottom. In reverse order every normal and front face points
  inwards: with `FrontSide` the near wall is culled and you see the lit
  inside of the far wall. The silhouette barely changes, so the mistake is
  easy to miss. `DoubleSide` hides it: the reversed profile then renders
  exactly like the right one.
- `CylinderGeometry` puts angle `theta` at x = r sin(theta), z = r cos(theta):
  theta 0 is +z and PI/2 is +x. A half cylinder from `thetaStart` PI/2 with
  `thetaLength` PI keeps the z <= 0 half; `thetaStart` PI keeps the x <= 0
  half.
- **`ExtrudeGeometry` bevels by default, and the bevel adds to the size.**
  z runs from -`bevelThickness` to `depth` + `bevelThickness`, and the
  outline grows by `bevelSize` on every side. With the defaults (0.2 and
  0.1) a 1 x 1 shape of depth 1 comes out 1.2 x 1.2 x 1.4, which swamps
  small parts. Set `bevelEnabled: false` or give both sizes, and tell the
  front from the back by the middle, `depth / 2`, not by 0 and `depth`.
- **`Raycaster` and `Box3.setFromObject()` don't update the parents'
  matrices**, and neither does `object.updateMatrixWorld()`, even with
  `true`. If a parent has moved since the last rendered frame, the ray
  misses and the box is in the old place. Call
  `object.updateWorldMatrix(true, true)` first. `getWorldPosition()` does
  update the parents itself.
- **A transparent (blended) mesh behind a transmissive `MeshPhysicalMaterial`
  is not seen through it.** The transmission pass renders only opaque
  objects into the texture the glass samples, and transparent objects are
  drawn after the glass, failing the depth test against it. An opaque mesh
  behind the glass does show through it.
- `CSS2DRenderer.render()` rewrites every label element's inline `display`
  (to hide labels behind the camera or invisible) and `transform` (its
  position) on every call. Code that hides, moves or clamps labels itself
  must do it after each `render()`, or its changes are lost.

## Performance notes

- Frame time varies by several milliseconds between identical measurements
  on this machine; the harness takes the median of three runs once the
  first comes over half the limit. Leave margin under the frame-time limit.
- Transmission is affordable here: making about 30 small meshes a
  transmissive `MeshPhysicalMaterial` took one demo's frame time from 0.8 to
  3.2 ms at 1920x1200. Most of the cost is the extra render of the opaque
  objects into the transmission texture, so it grows with the opaque scene
  more than with the number of glass meshes.
