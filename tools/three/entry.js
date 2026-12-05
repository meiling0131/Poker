// What the 3D table (js/ui/table3d.js) takes from three.js; tools/three/build.sh bundles just these into
// js/vendor/three.js (minified, the rest of three.js left out).
export {
  AdditiveBlending, BufferAttribute, CanvasTexture, CylinderGeometry, ExtrudeGeometry, Group,
  HemisphereLight, InstancedMesh, Mesh, MeshBasicMaterial, MeshStandardMaterial, NeutralToneMapping, Object3D, PCFShadowMap,
  PMREMGenerator, PerspectiveCamera, PlaneGeometry, Quaternion, SRGBColorSpace, Scene, Shape, ShapeGeometry, SpotLight,
  Vector3, WebGLRenderer,
} from 'three';
export { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
