import * as THREE from 'three';
import { createWillowTexture } from './textures';
import type { BatPoseFrame } from '../types/cricket';

/**
 * Exact half-size cricket bat physical dimensions shared with tracker/bat_model.py.
 * Local origin (0, 0, 0) = sweet spot center inside blade thickness.
 * +Y = toward handle top, -Z = striking face normal (facing bowler at identity pose).
 */
export const BAT_SPEC = {
  totalLengthM: 0.62,
  bladeLengthM: 0.4,
  bladeWidthM: 0.095,
  bladeThicknessM: 0.032,
  handleLengthM: 0.22,
  sweetSpotFromToeM: 0.13,
  // Local coordinates of the 4 asymmetric passive IR/retroreflective markers
  markers: [
    new THREE.Vector3(0.0, 0.45, -0.017), // Handle top
    new THREE.Vector3(-0.036, 0.245, -0.017), // Left shoulder (higher)
    new THREE.Vector3(0.036, 0.205, -0.017), // Right shoulder (40mm lower)
    new THREE.Vector3(0.0, -0.11, -0.017), // Toe center
  ],
};

const TRAIL_SAMPLES = 22;

export class BatRig {
  public readonly root = new THREE.Group();
  private readonly markerMeshes: THREE.Mesh[] = [];
  private readonly sweetSpotRing: THREE.Mesh;

  // Dynamic ribbon trail following the toe & shoulder during fast swings
  private readonly trailMesh: THREE.Mesh;
  private readonly trailPositions: Float32Array;
  private readonly toeHistory: THREE.Vector3[] = [];
  private readonly shoulderHistory: THREE.Vector3[] = [];
  private readonly tmpToe = new THREE.Vector3();
  private readonly tmpShoulder = new THREE.Vector3();

  public readonly currentPos = new THREE.Vector3(0.28, 0.42, 0.15);
  public readonly currentQuat = new THREE.Quaternion();
  public readonly currentVel = new THREE.Vector3();
  public readonly currentAngVel = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const willowTex = createWillowTexture();
    const bladeMat = new THREE.MeshStandardMaterial({
      map: willowTex,
      roughness: 0.52,
      metalness: 0.04,
    });
    const backSpineMat = new THREE.MeshStandardMaterial({
      color: '#d4ba88',
      roughness: 0.58,
    });
    const gripMat = new THREE.MeshStandardMaterial({
      color: '#182420',
      roughness: 0.85,
    });
    const accentBandMat = new THREE.MeshStandardMaterial({
      color: '#e8b949',
      roughness: 0.4,
    });

    // Main striking blade (center y = sweetSpotOffset: toe at -0.13, shoulder at +0.27 -> center y = +0.07)
    const bladeCenterY = BAT_SPEC.bladeLengthM / 2 - BAT_SPEC.sweetSpotFromToeM;
    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(
        BAT_SPEC.bladeWidthM,
        BAT_SPEC.bladeLengthM,
        BAT_SPEC.bladeThicknessM
      ),
      bladeMat
    );
    blade.position.set(0, bladeCenterY, 0);
    blade.castShadow = true;
    blade.receiveShadow = true;
    this.root.add(blade);

    // Classic triangular ridge spine on the back (+Z side)
    const spineGeo = new THREE.ConeGeometry(BAT_SPEC.bladeWidthM * 0.48, BAT_SPEC.bladeLengthM * 0.92, 4);
    const spine = new THREE.Mesh(spineGeo, backSpineMat);
    spine.rotation.y = Math.PI / 4;
    spine.scale.set(1.0, 1.0, 0.35);
    spine.position.set(0, bladeCenterY - 0.01, BAT_SPEC.bladeThicknessM * 0.55);
    spine.castShadow = true;
    this.root.add(spine);

    // Handle cylinder extending from shoulder (+0.27) up to +0.49
    const shoulderY = BAT_SPEC.bladeLengthM - BAT_SPEC.sweetSpotFromToeM;
    const handle = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0145, 0.0155, BAT_SPEC.handleLengthM, 14),
      gripMat
    );
    handle.position.set(0, shoulderY + BAT_SPEC.handleLengthM / 2, 0.002);
    handle.castShadow = true;
    this.root.add(handle);

    // Gold collar band on handle
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.018, 14), accentBandMat);
    collar.position.set(0, shoulderY + 0.025, 0.002);
    this.root.add(collar);

    // 4 Asymmetric Retroreflective / IR tracking dots on the front face
    const markerGeo = new THREE.CylinderGeometry(0.0075, 0.0075, 0.003, 14);
    for (const mp of BAT_SPEC.markers) {
      const mMat = new THREE.MeshStandardMaterial({
        color: '#e5ece8',
        emissive: '#3ef095',
        emissiveIntensity: 0.15,
        roughness: 0.25,
        metalness: 0.4,
      });
      const dot = new THREE.Mesh(markerGeo, mMat);
      dot.rotation.x = Math.PI / 2;
      dot.position.copy(mp);
      this.root.add(dot);
      this.markerMeshes.push(dot);
    }

    // Sweet-spot debug indicator ring (visible in practice/marker debug mode)
    const ringGeo = new THREE.RingGeometry(0.024, 0.032, 24);
    const ringMat = new THREE.MeshBasicMaterial({
      color: '#e8b949',
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    this.sweetSpotRing = new THREE.Mesh(ringGeo, ringMat);
    this.sweetSpotRing.position.set(0, 0, -BAT_SPEC.bladeThicknessM / 2 - 0.002);
    this.sweetSpotRing.visible = false;
    this.root.add(this.sweetSpotRing);

    scene.add(this.root);

    // Swing ribbon trail geometry (2 vertices per sample)
    const trailGeo = new THREE.BufferGeometry();
    this.trailPositions = new Float32Array(TRAIL_SAMPLES * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < TRAIL_SAMPLES - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPositions, 3));
    trailGeo.setIndex(indices);
    const trailMat = new THREE.MeshBasicMaterial({
      color: '#f2d072',
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.trailMesh = new THREE.Mesh(trailGeo, trailMat);
    this.trailMesh.frustumCulled = false;
    scene.add(this.trailMesh);

    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      this.toeHistory.push(this.currentPos.clone());
      this.shoulderHistory.push(this.currentPos.clone());
    }
  }

  public setDebugMarkers(visible: boolean): void {
    this.sweetSpotRing.visible = visible;
    for (const m of this.markerMeshes) {
      const mat = m.material as THREE.MeshStandardMaterial;
      mat.emissiveIntensity = visible ? 1.4 : 0.12;
      m.scale.setScalar(visible ? 1.45 : 1.0);
    }
  }

  public applyPose(pose: BatPoseFrame): void {
    this.currentPos.set(pose.pos_m[0], pose.pos_m[1], pose.pos_m[2]);
    this.currentQuat.set(pose.quat[0], pose.quat[1], pose.quat[2], pose.quat[3]).normalize();
    this.currentVel.set(pose.vel_mps[0], pose.vel_mps[1], pose.vel_mps[2]);
    this.currentAngVel.set(pose.ang_vel_rps[0], pose.ang_vel_rps[1], pose.ang_vel_rps[2]);

    this.root.position.copy(this.currentPos);
    this.root.quaternion.copy(this.currentQuat);

    // Update swing trail vertices
    this.tmpToe.set(0, -BAT_SPEC.sweetSpotFromToeM, 0).applyQuaternion(this.currentQuat).add(this.currentPos);
    this.tmpShoulder
      .set(0, BAT_SPEC.bladeLengthM - BAT_SPEC.sweetSpotFromToeM, 0)
      .applyQuaternion(this.currentQuat)
      .add(this.currentPos);

    this.toeHistory.pop();
    this.toeHistory.unshift(this.tmpToe.clone());
    this.shoulderHistory.pop();
    this.shoulderHistory.unshift(this.tmpShoulder.clone());

    const speed = this.currentVel.length();
    const trailMat = this.trailMesh.material as THREE.MeshBasicMaterial;
    trailMat.opacity = Math.min(0.32, Math.max(0, (speed - 3.0) * 0.025));

    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      const t = this.toeHistory[i];
      const s = this.shoulderHistory[i];
      const base = i * 6;
      this.trailPositions[base] = t.x;
      this.trailPositions[base + 1] = t.y;
      this.trailPositions[base + 2] = t.z;
      this.trailPositions[base + 3] = s.x;
      this.trailPositions[base + 4] = s.y;
      this.trailPositions[base + 5] = s.z;
    }
    this.trailMesh.geometry.attributes.position.needsUpdate = true;
  }

  public resetTrail(): void {
    for (let i = 0; i < TRAIL_SAMPLES; i++) {
      this.toeHistory[i].copy(this.currentPos);
      this.shoulderHistory[i].copy(this.currentPos);
    }
  }
}
