// helpers: a three.js node graph (Object3D per glTF node) built from a gltf-transform document
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import * as THREE from 'three';
export const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
export function graph(doc) {
  const root = doc.getRoot();
  const map = new Map(); // gltf node -> Object3D
  const top = new THREE.Object3D();
  const make = (n, parent) => {
    const o = new THREE.Object3D();
    o.name = n.getName();
    o.position.fromArray(n.getTranslation());
    o.quaternion.fromArray(n.getRotation());
    o.scale.fromArray(n.getScale());
    parent.add(o);
    map.set(n, o);
    for (const c of n.listChildren()) make(c, o);
  };
  for (const s of root.listScenes()) for (const n of s.listChildren()) make(n, top);
  top.updateMatrixWorld(true);
  return { top, map };
}
// bind-pose world matrix of each joint: the skinned mesh's world matrix times the inverse of its inverse bind matrix
export function bindWorld(doc, g) {
  const root = doc.getRoot();
  const skin = root.listSkins()[0];
  const meshNode = root.listNodes().find((n) => n.getSkin() === skin);
  const meshW = g.map.get(meshNode).matrixWorld.clone();
  const ibm = skin.getInverseBindMatrices().getArray();
  const out = new Map();
  skin.listJoints().forEach((j, i) => {
    const m = new THREE.Matrix4().fromArray(ibm.slice(i * 16, i * 16 + 16)).invert();
    out.set(j, meshW.clone().multiply(m));
  });
  return out;
}
