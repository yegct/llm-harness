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

## Driver quirks (verified)

- **Single-channel and float data textures read as zero** in shaders. An
  `R8` or `R32F` texture (for example a `DataTexture` with `RedFormat` or
  `FloatType`) samples as 0 everywhere, with no error. Use `RGBAFormat` with
  `UnsignedByteType` (RGBA8) for data textures, packing values into the
  channels if you need more precision.
- RGBA8 textures work normally.
- Shadows work on this driver: `PCFShadowMap` renders correctly under ANGLE
- Anisotropic filtering works on this driver:
  `renderer.capabilities.getMaxAnisotropy()` returns a usable value under
  ANGLE/radeonsi and a repeating mipmapped `CanvasTexture` with max
  anisotropy renders a checkerboard cleanly at grazing angles (no crawling),
  so distant tiling patterns are safe here.

## Precautions (not verified, but follow them)

- **Avoid float and half-float textures and render targets.**
  `EXT_color_buffer_float` is reported, but given the quirk above, results
  may be silently wrong. Use `UnsignedByteType` render targets.
- Some three.js paths default to half-float without saying so:
  - `EffectComposer` (`three/addons/postprocessing/EffectComposer.js`)
    creates `HalfFloatType` render targets unless you pass your own: pass a
    `WebGLRenderTarget` with `type: THREE.UnsignedByteType`.
  - `WebGLRenderer`'s `setEffects()` requires `outputBufferType` of
    `HalfFloatType` or `FloatType`: don't use it.
  - Transmission (`MeshPhysicalMaterial.transmission`) renders through a
    half-float target when the extension exists: avoid transmission.
- If something renders black, zero or flat for no visible reason, suspect
  this driver before your own maths: test with an RGBA8 texture or target.
- In r187 a plain `scene.background` Color is *not* tone mapped: it becomes
  the clear colour, converted only to the output colour space, so the
  on-screen rgb of a flat sky equals the hex whatever `toneMapping` and
  `toneMappingExposure` are (only texture backgrounds go through a shader).
  `scene.fog` does not affect the background either: distant meshes fade
  into the fog colour while a flat sky keeps its own, so a horizon seam can
  only come from the geometry, not from the sky.
- The runner reverts any path a send-back attempt wrote (including `shots/`
  and per-task `tasks/<id>/shots/` directories), while the task's other
  record files (`changes.md`, `attempt-log.md`) persist and are committed.
  Shot files therefore only persist for an accepted attempt; a task whose
  deliverable is shot files cannot survive a send-back.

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
- Shadows are off by default: set `renderer.shadowMap.enabled = true` (type
  `PCFShadowMap`), and `castShadow` / `receiveShadow` per object and light.
- A `ShaderMaterial` writes its output as-is: if your shader computes linear
  colour, include `#include <colorspace_fragment>` (and
  `#include <tonemapping_fragment>` if you use tone mapping) at the end of
  the fragment shader, as three.js's own shaders do.
- `PCFSoftShadowMap` is deprecated and silently converted to `PCFShadowMap`.
- ACESFilmicToneMapping scales color by exposure/0.6 before the RRT/ODT fit,
  crushing darks far harder than the common Narkowicz fit. FogExp2 is the
  exception: fog_fragment blends in sRGB output space after tone mapping,
  so on-screen fog is (approximately) the sRGB value of the hex — set it
  equal to the toneMapped:false horizon hex for a seamless horizon.
- r187 light intensities are physical units: a `MeshStandardMaterial`
  diffuse response is albedo * NdotL * intensity / pi (no legacy-lights
  scaling), so moderate intensities (hemisphere ~1.0 plus directional ~1.5)
  render bright gray, not clipped white.

## Performance notes

- Frame time varies by several milliseconds between identical measurements
  on this machine (some frames are held to 60 fps); the harness takes the
  median of three runs. Leave margin under the frame-time limit.
