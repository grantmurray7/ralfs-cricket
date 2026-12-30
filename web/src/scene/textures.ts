import * as THREE from 'three';

/**
 * Generates crisp procedural textures so the 3D stadium, pitch, ball, and willow bat
 * look rich and tactile on a living room TV with zero external image latency.
 */

export function createOutfieldTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Base lush cricket turf
  ctx.fillStyle = '#2d7a42';
  ctx.fillRect(0, 0, size, size);

  // Classic mowed turf stripes (alternating light/dark lawn bands)
  const stripes = 16;
  const stripeW = size / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(66, 156, 86, 0.34)' : 'rgba(20, 74, 36, 0.25)';
    ctx.fillRect(i * stripeW, 0, stripeW, size);
  }

  // Subtle concentric mowing ring shimmer
  ctx.strokeStyle = 'rgba(255, 255, 230, 0.05)';
  ctx.lineWidth = 18;
  for (let r = 80; r < size * 0.6; r += 75) {
    ctx.beginPath();
    ctx.arc(size / 2, size / 2, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Fine grass grain speckle
  for (let i = 0; i < 14000; i++) {
    const x = Math.random() * size;
    const y = Math.random() * size;
    ctx.fillStyle =
      Math.random() > 0.5 ? 'rgba(255, 255, 220, 0.045)' : 'rgba(8, 30, 14, 0.06)';
    ctx.fillRect(x, y, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

export function createPitchTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 2048;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Rolled sun-baked cricket clay gradient
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#b5a179');
  grad.addColorStop(0.18, '#cbb98e');
  grad.addColorStop(0.5, '#d6c69c');
  grad.addColorStop(0.82, '#cbb98e');
  grad.addColorStop(1, '#b5a179');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle dried grass wisps & clay speckle
  for (let i = 0; i < 9000; i++) {
    const x = Math.random() * w;
    const y = Math.random() * h;
    ctx.fillStyle =
      Math.random() > 0.45 ? 'rgba(128, 108, 72, 0.14)' : 'rgba(246, 236, 204, 0.15)';
    ctx.fillRect(x, y, 2, 5);
  }

  // Subtle bowler footmarks / good-length wear patches
  const wearSpots = [
    { x: w * 0.5, y: h * 0.28, rx: 48, ry: 95 },
    { x: w * 0.5, y: h * 0.72, rx: 48, ry: 95 },
    { x: w * 0.36, y: h * 0.16, rx: 32, ry: 60 },
    { x: w * 0.64, y: h * 0.84, rx: 32, ry: 60 },
  ];
  for (const s of wearSpots) {
    const wg = ctx.createRadialGradient(s.x, s.y, 4, s.x, s.y, s.ry);
    wg.addColorStop(0, 'rgba(122, 102, 68, 0.26)');
    wg.addColorStop(1, 'rgba(122, 102, 68, 0)');
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, s.rx, s.ry, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Crisp white chalk crease markings
  // Pitch mesh length = 22.56m centered at z = -8.84m (covers z = -20.12 to +2.44)
  // Striker stumps at z = +1.22, striker popping crease at z = 0.00
  // Bowler stumps at z = -18.90, bowler popping crease at z = -17.68
  const zToY = (z: number) => ((z - -20.12) / 22.56) * h;
  const xToPx = (x: number) => ((x + 1.525) / 3.05) * w;

  ctx.strokeStyle = 'rgba(252, 250, 245, 0.94)';
  ctx.lineWidth = 7;

  const drawCreaseSet = (stumpZ: number, poppingZ: number, returnEndZ: number) => {
    const yStump = zToY(stumpZ);
    const yPop = zToY(poppingZ);
    const yRetEnd = zToY(returnEndZ);

    // Bowling crease (stump line)
    ctx.beginPath();
    ctx.moveTo(xToPx(-1.32), yStump);
    ctx.lineTo(xToPx(1.32), yStump);
    ctx.stroke();

    // Popping crease (extended full width)
    ctx.beginPath();
    ctx.moveTo(xToPx(-1.5), yPop);
    ctx.lineTo(xToPx(1.5), yPop);
    ctx.stroke();

    // Return creases
    ctx.beginPath();
    ctx.moveTo(xToPx(-1.32), yPop);
    ctx.lineTo(xToPx(-1.32), yRetEnd);
    ctx.moveTo(xToPx(1.32), yPop);
    ctx.lineTo(xToPx(1.32), yRetEnd);
    ctx.stroke();

    // Wide guidelines
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(xToPx(-0.89), yPop);
    ctx.lineTo(xToPx(-0.89), yStump);
    ctx.moveTo(xToPx(0.89), yPop);
    ctx.lineTo(xToPx(0.89), yStump);
    ctx.stroke();
    ctx.lineWidth = 7;
  };

  drawCreaseSet(1.22, 0.0, 2.3);
  drawCreaseSet(-18.9, -17.68, -19.98);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function createCricketBallTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Rich crimson match leather (high visibility against bright sightscreen & turf)
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#a61420');
  grad.addColorStop(0.5, '#c91c2b');
  grad.addColorStop(1, '#8c0f19');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle leather grain
  for (let i = 0; i < 2000; i++) {
    ctx.fillStyle =
      Math.random() > 0.5 ? 'rgba(255, 220, 220, 0.06)' : 'rgba(40, 0, 0, 0.09)';
    ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }

  // Prominent stitched linen seam around equator
  ctx.fillStyle = 'rgba(247, 240, 226, 0.94)';
  const seamY = h / 2;
  for (let x = 0; x < w; x += 12) {
    ctx.fillRect(x, seamY - 7, 7, 3);
    ctx.fillRect(x + 4, seamY - 1, 7, 2);
    ctx.fillRect(x, seamY + 4, 7, 3);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createWillowTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // English willow warm blonde tone
  const grad = ctx.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, '#d8be8f');
  grad.addColorStop(0.5, '#ead5ab');
  grad.addColorStop(1, '#d1b584');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Vertical natural willow wood grains
  for (let i = 0; i < 14; i++) {
    const x = (i + 0.5) * (w / 14) + (Math.random() - 0.5) * 4;
    ctx.strokeStyle = 'rgba(145, 112, 62, 0.25)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.bezierCurveTo(x + 3, h * 0.35, x - 3, h * 0.65, x + 1, h);
    ctx.stroke();
  }

  // Subtle green/gold "RALF'S" bat sticker near upper blade
  ctx.fillStyle = '#155333';
  ctx.fillRect(w * 0.14, h * 0.22, w * 0.72, h * 0.14);
  ctx.fillStyle = '#e8b949';
  ctx.fillRect(w * 0.14, h * 0.35, w * 0.72, 6);
  ctx.fillStyle = '#f7f4ec';
  ctx.font = 'bold 26px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText("RALF'S", w * 0.5, h * 0.31);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createBoundaryBoardTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#103b25';
  ctx.fillRect(0, 0, w, h);

  ctx.fillStyle = '#e8b949';
  ctx.fillRect(0, 0, w, 12);
  ctx.fillRect(0, h - 10, w, 10);

  ctx.fillStyle = '#f7f4ec';
  ctx.font = 'bold 46px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText("RALF'S CRICKET   •   LIVING ROOM OVAL   •   240HZ SIM", w / 2, h / 2 + 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.repeat.set(10, 1);
  return tex;
}
