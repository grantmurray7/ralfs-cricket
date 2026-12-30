import * as THREE from 'three';
import {
  createBoundaryBoardTexture,
  createOutfieldTexture,
  createPitchTexture,
} from './textures';

export const BOUNDARY_RADIUS_M = 65;
export const STRIKER_STUMPS_Z = 1.22;
export const BOWLER_STUMPS_Z = -18.9;
export const STUMP_HEIGHT_M = 0.711;
export const STUMP_SPREAD_X = 0.1143; // half of 0.2286m (9 inches)

interface DynamicPiece {
  mesh: THREE.Mesh;
  homePos: THREE.Vector3;
  homeQuat: THREE.Quaternion;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  active: boolean;
}

export class StadiumScene {
  public readonly group = new THREE.Group();
  private readonly strikerPieces: DynamicPiece[] = [];
  private stumpsBroken = false;

  constructor(scene: THREE.Scene) {
    this.buildSkyAndLighting(scene);
    this.buildGroundAndPitch();
    this.buildStumps();
    this.buildSightscreensAndStands();
    this.buildFloodlights();
    scene.add(this.group);
  }

  private buildSkyAndLighting(scene: THREE.Scene): void {
    // Warm golden-afternoon stadium sky gradient
    const skyGeo = new THREE.SphereGeometry(260, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: new THREE.Color('#2a6fb3') },
        horizonColor: { value: new THREE.Color('#d7e7f5') },
        sunGlow: { value: new THREE.Color('#ffebc2') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 topColor;
        uniform vec3 horizonColor;
        uniform vec3 sunGlow;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          float t = clamp(pow(max(h, 0.0), 0.55), 0.0, 1.0);
          vec3 col = mix(horizonColor, topColor, t);
          float sunBand = exp(-abs(h - 0.08) * 14.0) * 0.22;
          col = mix(col, sunGlow, sunBand);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    scene.add(sky);

    scene.fog = new THREE.FogExp2('#c9dfee', 0.0022);

    // Crisp sunlight + stadium sky hemisphere bounce
    const hemi = new THREE.HemisphereLight('#e9f5ff', '#2c5c34', 0.9);
    scene.add(hemi);

    const sun = new THREE.DirectionalLight('#fff6e3', 1.65);
    sun.position.set(42, 68, -28);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 10;
    sun.shadow.camera.far = 180;
    const d = 42;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0005;
    scene.add(sun);

    const fill = new THREE.DirectionalLight('#a7d0f5', 0.38);
    fill.position.set(-38, 24, 34);
    scene.add(fill);
  }

  private buildGroundAndPitch(): void {
    // Center the oval around the pitch midpoint z = -8.84m
    const ovalCenterZ = -8.84;

    // Outer lush turf apron
    const outfieldTex = createOutfieldTexture();
    const outerGeo = new THREE.CircleGeometry(BOUNDARY_RADIUS_M + 18, 96);
    const outerMat = new THREE.MeshStandardMaterial({
      map: outfieldTex,
      roughness: 0.92,
      metalness: 0.0,
    });
    const outerGround = new THREE.Mesh(outerGeo, outerMat);
    outerGround.rotation.x = -Math.PI / 2;
    outerGround.position.set(0, -0.015, ovalCenterZ);
    outerGround.receiveShadow = true;
    this.group.add(outerGround);

    // 30-yard (27.43m) inner fielding circle dashed white ring
    const circlePts: THREE.Vector3[] = [];
    const innerR = 27.43;
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      circlePts.push(new THREE.Vector3(Math.cos(a) * innerR, 0.01, ovalCenterZ + Math.sin(a) * innerR));
    }
    const circleGeo = new THREE.BufferGeometry().setFromPoints(circlePts);
    const circleMat = new THREE.LineDashedMaterial({
      color: 0xf7f4ec,
      dashSize: 1.4,
      gapSize: 1.1,
      opacity: 0.65,
      transparent: true,
    });
    const innerRing = new THREE.Line(circleGeo, circleMat);
    innerRing.computeLineDistances();
    this.group.add(innerRing);

    // Boundary rope (crisp white/amber cushion torus)
    const ropeGeo = new THREE.TorusGeometry(BOUNDARY_RADIUS_M, 0.22, 10, 128);
    const ropeMat = new THREE.MeshStandardMaterial({
      color: '#f5f2e8',
      roughness: 0.6,
    });
    const rope = new THREE.Mesh(ropeGeo, ropeMat);
    rope.rotation.x = Math.PI / 2;
    rope.position.set(0, 0.14, ovalCenterZ);
    rope.castShadow = true;
    rope.receiveShadow = true;
    this.group.add(rope);

    // Advertising boundary boards just outside the rope
    const boardTex = createBoundaryBoardTexture();
    const boardGeo = new THREE.CylinderGeometry(
      BOUNDARY_RADIUS_M + 2.4,
      BOUNDARY_RADIUS_M + 2.4,
      1.15,
      96,
      1,
      true
    );
    const boardMat = new THREE.MeshStandardMaterial({
      map: boardTex,
      side: THREE.BackSide,
      roughness: 0.55,
    });
    const boards = new THREE.Mesh(boardGeo, boardMat);
    boards.position.set(0, 0.58, ovalCenterZ);
    this.group.add(boards);

    // Rolled clay pitch strip (3.05m wide x 22.56m long centered at z = -8.84m)
    const pitchTex = createPitchTexture();
    const pitchGeo = new THREE.PlaneGeometry(3.05, 22.56);
    const pitchMat = new THREE.MeshStandardMaterial({
      map: pitchTex,
      roughness: 0.88,
      metalness: 0.0,
    });
    const pitch = new THREE.Mesh(pitchGeo, pitchMat);
    pitch.rotation.x = -Math.PI / 2;
    pitch.position.set(0, 0.004, ovalCenterZ);
    pitch.receiveShadow = true;
    this.group.add(pitch);
  }

  private buildStumps(): void {
    const woodMat = new THREE.MeshStandardMaterial({
      color: '#e6c585',
      roughness: 0.48,
      metalness: 0.02,
    });
    const bailMat = new THREE.MeshStandardMaterial({
      color: '#f2d99d',
      roughness: 0.42,
    });
    const bandMat = new THREE.MeshStandardMaterial({
      color: '#185e38',
      roughness: 0.5,
    });

    const createSet = (zPos: number, makeDynamic: boolean) => {
      const xs = [-STUMP_SPREAD_X, 0, STUMP_SPREAD_X];
      for (const x of xs) {
        const geo = new THREE.CylinderGeometry(0.017, 0.018, STUMP_HEIGHT_M, 14);
        const stump = new THREE.Mesh(geo, woodMat);
        stump.position.set(x, STUMP_HEIGHT_M / 2, zPos);
        stump.castShadow = true;
        stump.receiveShadow = true;

        // Subtle green broadcast branding band near middle of stump
        const band = new THREE.Mesh(
          new THREE.CylinderGeometry(0.0182, 0.0182, 0.14, 14),
          bandMat
        );
        band.position.y = 0.02;
        stump.add(band);

        this.group.add(stump);
        if (makeDynamic) {
          this.strikerPieces.push({
            mesh: stump,
            homePos: stump.position.clone(),
            homeQuat: stump.quaternion.clone(),
            vel: new THREE.Vector3(),
            angVel: new THREE.Vector3(),
            active: false,
          });
        }
      }

      // Two bails resting across the top grooves
      for (const bx of [-STUMP_SPREAD_X / 2, STUMP_SPREAD_X / 2]) {
        const bail = new THREE.Mesh(
          new THREE.CylinderGeometry(0.008, 0.008, STUMP_SPREAD_X * 0.92, 10),
          bailMat
        );
        bail.rotation.z = Math.PI / 2;
        bail.position.set(bx, STUMP_HEIGHT_M + 0.01, zPos);
        bail.castShadow = true;
        this.group.add(bail);
        if (makeDynamic) {
          this.strikerPieces.push({
            mesh: bail,
            homePos: bail.position.clone(),
            homeQuat: bail.quaternion.clone(),
            vel: new THREE.Vector3(),
            angVel: new THREE.Vector3(),
            active: false,
          });
        }
      }
    };

    createSet(STRIKER_STUMPS_Z, true);
    createSet(BOWLER_STUMPS_Z, false);
  }

  private buildSightscreensAndStands(): void {
    const ovalCenterZ = -8.84;

    // Bright matte-white sightscreen directly behind the bowler (-Z) so the red ball stands out clearly on a TV!
    const screenGroup = new THREE.Group();
    const screenMat = new THREE.MeshStandardMaterial({
      color: '#f5f6f3',
      roughness: 0.95,
      metalness: 0.0,
    });
    const frameMat = new THREE.MeshStandardMaterial({
      color: '#20332b',
      roughness: 0.65,
    });

    const board = new THREE.Mesh(new THREE.BoxGeometry(15.5, 5.4, 0.35), screenMat);
    board.position.set(0, 2.9, ovalCenterZ - BOUNDARY_RADIUS_M - 3.6);
    board.receiveShadow = true;
    screenGroup.add(board);

    const topTrim = new THREE.Mesh(new THREE.BoxGeometry(15.9, 0.25, 0.45), frameMat);
    topTrim.position.set(0, 5.65, ovalCenterZ - BOUNDARY_RADIUS_M - 3.6);
    screenGroup.add(topTrim);
    this.group.add(screenGroup);

    // Tiered stadium stands ringing the oval (leaving a clean cutout behind the bowler sightscreen)
    const standMat = new THREE.MeshStandardMaterial({
      color: '#24362f',
      roughness: 0.85,
    });
    const roofMat = new THREE.MeshStandardMaterial({
      color: '#ecebe4',
      roughness: 0.5,
      metalness: 0.1,
    });

    const segments = 20;
    const standRadius = BOUNDARY_RADIUS_M + 10.5;
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const sx = Math.cos(angle) * standRadius;
      const sz = ovalCenterZ + Math.sin(angle) * standRadius;

      // Skip directly behind sightscreen so the white sightscreen stays ultra clean
      if (sz < ovalCenterZ - BOUNDARY_RADIUS_M && Math.abs(sx) < 14) continue;

      const block = new THREE.Group();
      block.position.set(sx, 0, sz);
      block.lookAt(0, 0, ovalCenterZ);

      // Three stepped seating tiers
      for (let t = 0; t < 3; t++) {
        const tier = new THREE.Mesh(
          new THREE.BoxGeometry(20.5, 2.1, 3.2),
          standMat
        );
        tier.position.set(0, 1.05 + t * 2.1, -(t * 2.8));
        block.add(tier);
      }

      // Stylized cantilevered stadium roof
      const roof = new THREE.Mesh(new THREE.BoxGeometry(21.5, 0.45, 9.6), roofMat);
      roof.position.set(0, 9.6, -2.5);
      roof.rotation.x = 0.08;
      block.add(roof);

      // Subtle warm crowd color strip accents on tiers
      const crowdColors = ['#d94343', '#e8b949', '#f7f4ec', '#3a9d6a', '#4888b8'];
      const crowdStrip = new THREE.Mesh(
        new THREE.BoxGeometry(19.2, 0.55, 0.55),
        new THREE.MeshStandardMaterial({
          color: crowdColors[i % crowdColors.length],
          roughness: 0.9,
        })
      );
      crowdStrip.position.set(0, 4.4, -2.6);
      block.add(crowdStrip);

      this.group.add(block);
    }
  }

  private buildFloodlights(): void {
    const ovalCenterZ = -8.84;
    const poleMat = new THREE.MeshStandardMaterial({
      color: '#cfd6d2',
      metalness: 0.4,
      roughness: 0.4,
    });
    const headMat = new THREE.MeshBasicMaterial({ color: '#fff9e8' });

    const angles = [0.65, 2.48, 3.82, 5.64];
    const r = BOUNDARY_RADIUS_M + 19;

    for (const a of angles) {
      const px = Math.cos(a) * r;
      const pz = ovalCenterZ + Math.sin(a) * r;

      const tower = new THREE.Group();
      tower.position.set(px, 0, pz);
      tower.lookAt(0, 12, ovalCenterZ);

      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.95, 36, 10), poleMat);
      mast.position.y = 18;
      tower.add(mast);

      const lightBank = new THREE.Mesh(new THREE.BoxGeometry(7.2, 3.6, 0.8), headMat);
      lightBank.position.set(0, 36, 0.6);
      lightBank.rotation.x = 0.25;
      tower.add(lightBank);

      this.group.add(tower);
    }
  }

  /** Shatter striker stumps & bails with ballistic impulses when bowled! */
  public shatterStrikerStumps(ballPos: THREE.Vector3, ballVel: THREE.Vector3): void {
    if (this.stumpsBroken) return;
    this.stumpsBroken = true;

    for (const piece of this.strikerPieces) {
      const dist = piece.mesh.position.distanceTo(ballPos);
      const proximity = Math.max(0.25, 1.3 - dist * 2.2);
      piece.active = true;
      piece.vel.set(
        ballVel.x * 0.4 + (piece.mesh.position.x - ballPos.x) * 9 + (Math.random() - 0.5) * 2.5,
        2.6 + Math.random() * 3.4 * proximity,
        Math.max(3.5, Math.abs(ballVel.z) * 0.38) * proximity
      );
      piece.angVel.set(
        (Math.random() - 0.5) * 18,
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 18
      );
    }
  }

  public resetStrikerStumps(): void {
    this.stumpsBroken = false;
    for (const p of this.strikerPieces) {
      p.active = false;
      p.mesh.position.copy(p.homePos);
      p.mesh.quaternion.copy(p.homeQuat);
      p.vel.set(0, 0, 0);
      p.angVel.set(0, 0, 0);
    }
  }

  public update(dt: number): void {
    if (!this.stumpsBroken) return;

    for (const p of this.strikerPieces) {
      if (!p.active) continue;
      p.vel.y -= 9.81 * dt;
      p.mesh.position.addScaledVector(p.vel, dt);

      const dq = new THREE.Quaternion().setFromEuler(
        new THREE.Euler(p.angVel.x * dt, p.angVel.y * dt, p.angVel.z * dt)
      );
      p.mesh.quaternion.multiply(dq);

      if (p.mesh.position.y < 0.04) {
        p.mesh.position.y = 0.04;
        p.vel.y = -p.vel.y * 0.35;
        p.vel.x *= 0.72;
        p.vel.z *= 0.72;
        p.angVel.multiplyScalar(0.7);
        if (Math.abs(p.vel.y) < 0.15 && p.vel.lengthSq() < 0.05) {
          p.active = false;
        }
      }
    }
  }
}
