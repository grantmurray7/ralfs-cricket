import * as THREE from 'three';
import { createCricketBallTexture } from './textures';
import type { BowlingLength } from '../types/cricket';

export const BALL_RADIUS_M = 0.036; // Standard cricket ball ~72mm diameter

const MAX_TRAIL_POINTS = 260;

export class BallVisuals {
  public readonly ballMesh: THREE.Mesh;
  private readonly shadowMesh: THREE.Mesh;
  private readonly bounceMarker: THREE.Mesh;
  private readonly bounceGlow: THREE.Mesh;

  // Hawkeye-style 3D trajectory line
  private readonly preHitLine: THREE.Line;
  private readonly postHitLine: THREE.Line;
  private preHitPoints: THREE.Vector3[] = [];
  private postHitPoints: THREE.Vector3[] = [];
  private trajectoryVisible = true;

  constructor(scene: THREE.Scene) {
    const ballTex = createCricketBallTexture();
    // Slight scale boost (1.28x) for crystal-clear readability on a living-room TV across the room
    const ballGeo = new THREE.SphereGeometry(BALL_RADIUS_M * 1.28, 24, 18);
    const ballMat = new THREE.MeshStandardMaterial({
      map: ballTex,
      roughness: 0.3,
      metalness: 0.08,
    });
    this.ballMesh = new THREE.Mesh(ballGeo, ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.visible = false;
    scene.add(this.ballMesh);

    // Crisp ground contact shadow directly below the ball (critical height depth cue on TV!)
    const shadowGeo = new THREE.CircleGeometry(BALL_RADIUS_M * 2.1, 20);
    const shadowMat = new THREE.MeshBasicMaterial({
      color: '#06120c',
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.shadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    this.shadowMesh.rotation.x = -Math.PI / 2;
    this.shadowMesh.visible = false;
    scene.add(this.shadowMesh);

    // Pitch bounce target / impact ring (color-coded by length)
    this.bounceMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.17, 28),
      new THREE.MeshBasicMaterial({
        color: '#e8b949',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      })
    );
    this.bounceMarker.rotation.x = -Math.PI / 2;
    this.bounceMarker.position.y = 0.015;
    this.bounceMarker.visible = false;
    scene.add(this.bounceMarker);

    this.bounceGlow = new THREE.Mesh(
      new THREE.CircleGeometry(0.11, 24),
      new THREE.MeshBasicMaterial({
        color: '#e8b949',
        transparent: true,
        opacity: 0.25,
        depthWrite: false,
      })
    );
    this.bounceGlow.rotation.x = -Math.PI / 2;
    this.bounceGlow.position.y = 0.014;
    this.bounceGlow.visible = false;
    scene.add(this.bounceGlow);

    // Pre-hit (delivery) Hawkeye ribbon line
    const preGeo = new THREE.BufferGeometry();
    preGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_POINTS * 3), 3)
    );
    this.preHitLine = new THREE.Line(
      preGeo,
      new THREE.LineBasicMaterial({
        color: '#f5f0dc',
        transparent: true,
        opacity: 0.65,
      })
    );
    this.preHitLine.frustumCulled = false;
    scene.add(this.preHitLine);

    // Post-hit (shot) Hawkeye trajectory line
    const postGeo = new THREE.BufferGeometry();
    postGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(MAX_TRAIL_POINTS * 3), 3)
    );
    this.postHitLine = new THREE.Line(
      postGeo,
      new THREE.LineBasicMaterial({
        color: '#f0be49',
        transparent: true,
        opacity: 0.9,
      })
    );
    this.postHitLine.frustumCulled = false;
    scene.add(this.postHitLine);
  }

  public setTrajectoryVisible(visible: boolean): void {
    this.trajectoryVisible = visible;
    this.preHitLine.visible = visible;
    this.postHitLine.visible = visible;
  }

  public clearTrails(): void {
    this.preHitPoints = [];
    this.postHitPoints = [];
    this.syncLine(this.preHitLine, this.preHitPoints);
    this.syncLine(this.postHitLine, this.postHitPoints);
    this.bounceMarker.visible = false;
    this.bounceGlow.visible = false;
  }

  public showBounceMarker(x: number, z: number, length: Exclude<BowlingLength, 'auto'>): void {
    const colorMap: Record<Exclude<BowlingLength, 'auto'>, string> = {
      yorker: '#ff5d5d',
      full: '#f0be49',
      good: '#4ce08a',
      short: '#5ec3eb',
    };
    const col = colorMap[length];
    (this.bounceMarker.material as THREE.MeshBasicMaterial).color.set(col);
    (this.bounceGlow.material as THREE.MeshBasicMaterial).color.set(col);
    this.bounceMarker.position.set(x, 0.018, z);
    this.bounceGlow.position.set(x, 0.016, z);
    this.bounceMarker.visible = true;
    this.bounceGlow.visible = true;
  }

  public updateBall(
    pos: THREE.Vector3,
    spin: THREE.Vector3,
    dt: number,
    visible: boolean,
    isPostHit: boolean
  ): void {
    this.ballMesh.visible = visible;
    this.shadowMesh.visible = visible;
    if (!visible) return;

    this.ballMesh.position.copy(pos);
    this.ballMesh.rotation.x += spin.x * dt * 0.45;
    this.ballMesh.rotation.y += spin.y * dt * 0.45;
    this.ballMesh.rotation.z += spin.z * dt * 0.45;

    // Ground shadow scales and softens with ball altitude
    const h = Math.max(0, pos.y);
    this.shadowMesh.position.set(pos.x, 0.012, pos.z);
    const scale = 1 + Math.min(2.6, h * 0.25);
    this.shadowMesh.scale.setScalar(scale);
    (this.shadowMesh.material as THREE.MeshBasicMaterial).opacity = Math.max(
      0.08,
      0.44 - h * 0.045
    );

    if (this.trajectoryVisible) {
      const targetArr = isPostHit ? this.postHitPoints : this.preHitPoints;
      const last = targetArr[targetArr.length - 1];
      if (!last || last.distanceToSquared(pos) > 0.06) {
        if (targetArr.length < MAX_TRAIL_POINTS) {
          targetArr.push(pos.clone());
          this.syncLine(isPostHit ? this.postHitLine : this.preHitLine, targetArr);
        }
      }
    }
  }

  private syncLine(line: THREE.Line, pts: THREE.Vector3[]): void {
    const attr = line.geometry.attributes.position as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < pts.length; i++) {
      arr[i * 3] = pts[i].x;
      arr[i * 3 + 1] = pts[i].y;
      arr[i * 3 + 2] = pts[i].z;
    }
    line.geometry.setDrawRange(0, pts.length);
    attr.needsUpdate = true;
  }
}
