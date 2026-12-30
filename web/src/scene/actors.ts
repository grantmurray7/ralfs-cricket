import * as THREE from 'three';

export interface FielderEntity {
  name: string;
  group: THREE.Group;
  homePos: THREE.Vector3;
  pos: THREE.Vector3;
  maxSpeedMps: number;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  phase: number;
}

const FIELDER_POSITIONS: { name: string; x: number; z: number }[] = [
  { name: 'Wicketkeeper', x: 0.15, z: 5.5 },
  { name: 'First Slip', x: 1.8, z: 4.8 },
  { name: 'Point', x: 24, z: -2 },
  { name: 'Cover', x: 28, z: -18 },
  { name: 'Mid-Off', x: 13, z: -32 },
  { name: 'Mid-On', x: -13, z: -32 },
  { name: 'Mid-Wicket', x: -27, z: -16 },
  { name: 'Square Leg', x: -24, z: 2 },
  { name: 'Fine Leg', x: -18, z: 26 },
  { name: 'Third Man', x: 20, z: 24 },
];

function createStylizedPlayer(jerseyColor: string, accentColor: string): {
  group: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
} {
  const group = new THREE.Group();
  const kitMat = new THREE.MeshStandardMaterial({ color: jerseyColor, roughness: 0.72 });
  const accentMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.6 });
  const skinMat = new THREE.MeshStandardMaterial({ color: '#dba985', roughness: 0.75 });
  const shoeMat = new THREE.MeshStandardMaterial({ color: '#1c2422', roughness: 0.8 });

  // Torso
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.16, 0.58, 12), kitMat);
  torso.position.y = 1.15;
  torso.castShadow = true;
  group.add(torso);

  // Accent chest stripe
  const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.195, 0.185, 0.14, 12), accentMat);
  stripe.position.y = 1.24;
  group.add(stripe);

  // Head + cap
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.135, 14, 12), skinMat);
  head.position.y = 1.62;
  head.castShadow = true;
  group.add(head);

  const cap = new THREE.Mesh(
    new THREE.SphereGeometry(0.142, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.55),
    accentMat
  );
  cap.position.y = 1.64;
  group.add(cap);

  // Left arm (static counterbalance)
  const leftArm = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.048, 0.56, 10), kitMat);
  leftArm.position.set(-0.24, 1.14, 0);
  leftArm.rotation.z = 0.18;
  group.add(leftArm);

  // Pivoting right arm (animated for bowling action)
  const rightArm = new THREE.Group();
  rightArm.position.set(0.24, 1.38, 0);
  const armMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.048, 0.58, 10), kitMat);
  armMesh.position.y = -0.26;
  armMesh.castShadow = true;
  rightArm.add(armMesh);
  group.add(rightArm);

  // Legs
  const legGeo = new THREE.CylinderGeometry(0.075, 0.06, 0.78, 10);
  const leftLeg = new THREE.Mesh(legGeo, kitMat);
  leftLeg.position.set(-0.1, 0.45, 0);
  leftLeg.castShadow = true;
  group.add(leftLeg);

  const rightLeg = new THREE.Mesh(legGeo, kitMat);
  rightLeg.position.set(0.1, 0.45, 0);
  rightLeg.castShadow = true;
  group.add(rightLeg);

  // Shoes
  const shoeGeo = new THREE.BoxGeometry(0.11, 0.08, 0.22);
  const ls = new THREE.Mesh(shoeGeo, shoeMat);
  ls.position.set(0, -0.38, 0.04);
  leftLeg.add(ls);

  const rs = new THREE.Mesh(shoeGeo, shoeMat);
  rs.position.set(0, -0.38, 0.04);
  rightLeg.add(rs);

  return { group, rightArm, leftLeg, rightLeg };
}

export class StadiumActors {
  public readonly bowlerGroup: THREE.Group;
  private readonly bowlerArm: THREE.Group;
  private readonly bowlerLeftLeg: THREE.Mesh;
  private readonly bowlerRightLeg: THREE.Mesh;

  public readonly fielders: FielderEntity[] = [];

  constructor(scene: THREE.Scene) {
    // Bowler in crisp cream/emerald kit at the far end facing +Z (toward striker)
    const bowler = createStylizedPlayer('#f2efe6', '#155c37');
    this.bowlerGroup = bowler.group;
    this.bowlerArm = bowler.rightArm;
    this.bowlerLeftLeg = bowler.leftLeg;
    this.bowlerRightLeg = bowler.rightLeg;
    this.bowlerGroup.position.set(0.42, 0, -25.5);
    scene.add(this.bowlerGroup);

    // 10 fielding positions around the oval
    for (const f of FIELDER_POSITIONS) {
      const p = createStylizedPlayer('#f4f2eb', '#1f6a42');
      p.group.position.set(f.x, 0, f.z);
      p.group.lookAt(0, 0, 0);
      scene.add(p.group);

      this.fielders.push({
        name: f.name,
        group: p.group,
        homePos: new THREE.Vector3(f.x, 0, f.z),
        pos: new THREE.Vector3(f.x, 0, f.z),
        maxSpeedMps: f.name === 'Wicketkeeper' ? 5.2 : 7.4,
        leftLeg: p.leftLeg,
        rightLeg: p.rightLeg,
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  /**
   * Animate the bowler run-up & windmill delivery arm.
   * progress: 0 -> start of run-up (-26m), 1 -> release at crease (-17.7m), >1 -> follow-through.
   */
  public setBowlerRunup(progress: number, overTheWicketX = 0.42): void {
    const clamped = Math.min(progress, 1.35);
    const z = THREE.MathUtils.lerp(-25.8, -17.6, Math.min(clamped, 1.0)) + Math.max(0, clamped - 1.0) * 3.8;
    const hop = clamped > 0.85 && clamped < 1.05 ? Math.sin(((clamped - 0.85) / 0.2) * Math.PI) * 0.28 : 0;

    this.bowlerGroup.position.set(overTheWicketX, hop, z);
    this.bowlerGroup.rotation.y = 0; // facing +Z toward batter

    // Stride legs during run-up
    const stride = Math.sin(clamped * 22) * (clamped < 1.25 ? 0.55 : 0.08);
    this.bowlerLeftLeg.rotation.x = stride;
    this.bowlerRightLeg.rotation.x = -stride;

    // Classic windmill bowling arm rotation culminating at progress = 1.0 (vertical release!)
    if (clamped < 0.72) {
      this.bowlerArm.rotation.x = Math.sin(clamped * 16) * 0.45;
    } else {
      const armT = Math.min(1, (clamped - 0.72) / 0.34);
      // Sweeps back, up over head (PI), and down through follow-through
      this.bowlerArm.rotation.x = -armT * Math.PI * 1.95;
    }
  }

  public resetFielders(): void {
    for (const f of this.fielders) {
      f.pos.copy(f.homePos);
      f.group.position.copy(f.homePos);
      f.group.lookAt(0, 0, 0);
      f.leftLeg.rotation.x = 0;
      f.rightLeg.rotation.x = 0;
    }
  }

  /**
   * Move fielders intelligently toward the ball once hit.
   * Returns the intercepting fielder if one reaches/catches the ball!
   */
  public updateFieldersForBall(
    ballPos: THREE.Vector3,
    ballVel: THREE.Vector3,
    hasBouncedAfterHit: boolean,
    dt: number
  ): { fielder: FielderEntity; isCatch: boolean } | null {
    // Predict ball ground position 0.5s ahead so fielders run intercept angles
    const targetX = ballPos.x + ballVel.x * 0.35;
    const targetZ = ballPos.z + ballVel.z * 0.35;

    let closestDist = Infinity;
    let chaserIdx = -1;

    for (let i = 0; i < this.fielders.length; i++) {
      const f = this.fielders[i];
      const dx = targetX - f.pos.x;
      const dz = targetZ - f.pos.z;
      const d = Math.hypot(dx, dz);
      if (d < closestDist) {
        closestDist = d;
        chaserIdx = i;
      }
    }

    for (let i = 0; i < this.fielders.length; i++) {
      const f = this.fielders[i];
      const isPrimary = i === chaserIdx;
      const dx = (isPrimary ? ballPos.x : targetX) - f.pos.x;
      const dz = (isPrimary ? ballPos.z : targetZ) - f.pos.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 0.35 && (isPrimary || dist < 18)) {
        const speed = isPrimary ? f.maxSpeedMps : f.maxSpeedMps * 0.55;
        const step = Math.min(dist, speed * dt);
        f.pos.x += (dx / dist) * step;
        f.pos.z += (dz / dist) * step;
        f.group.position.copy(f.pos);
        f.group.lookAt(ballPos.x, 0, ballPos.z);

        f.phase += dt * 15;
        const swing = Math.sin(f.phase) * 0.55;
        f.leftLeg.rotation.x = swing;
        f.rightLeg.rotation.x = -swing;
      } else {
        f.group.lookAt(ballPos.x, 0, ballPos.z);
        f.leftLeg.rotation.x *= 0.85;
        f.rightLeg.rotation.x *= 0.85;
      }

      // Check ball catch / ground field interception
      const horizDist = Math.hypot(ballPos.x - f.pos.x, ballPos.z - f.pos.z);
      if (!hasBouncedAfterHit) {
        // Catchable in the air within realistic diving/reaching envelope (height 0.15m - 2.35m)
        const catchRadius = f.name === 'Wicketkeeper' || f.name === 'First Slip' ? 1.35 : 1.75;
        if (horizDist < catchRadius && ballPos.y >= 0.12 && ballPos.y <= 2.35) {
          return { fielder: f, isCatch: true };
        }
      } else {
        // Ground fielding stop
        if (horizDist < 1.85 && ballPos.y <= 1.6) {
          return { fielder: f, isCatch: false };
        }
      }
    }

    return null;
  }
}
