// Explicit local consumer qualification. Original non-musical noise only.
// No browser microphone, provider, network, game save or live access.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const [worldArg, webArg, coreArg, dependencyArg, chromium, playwrightDir, worldPin, webPin, corePin, reportArg] = process.argv.slice(2);
if (![worldArg, webArg, coreArg, dependencyArg, chromium, playwrightDir].every(Boolean) ||
    ![worldPin, webPin, corePin].every(pin => /^[a-f0-9]{64}$/.test(pin ?? ""))) {
  throw Error("Usage: node tests/fixtures/qualify-resident-voxel-web-audio.mjs <world.tgz> <web.tgz> <core.tgz> <world-node_modules> <chromium-executable> <local-playwright-directory> <world-sha256> <web-sha256> <core-sha256> [report.json]");
}
const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const sha = value => createHash("sha256").update(value).digest("hex");
const scratch = mkdtempSync(join(tmpdir(), "voxel-path-audio-"));
function command(exe, args) {
  const result = spawnSync(exe, args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 30000 });
  if (result.status !== 0) throw Error(`${exe} failed: ${result.error ?? result.signal ?? ""} ${result.stderr}`);
  return result.stdout.trim();
}
function unpack(arg, name, expectedName, expectedHash) {
  const archive = resolve(arg);
  assert.ok(statSync(archive).size <= 16 * 1024 * 1024);
  const hash = sha(readFileSync(archive));
  assert.equal(hash, expectedHash, "archive pin");
  for (const path of command("tar", ["-tzf", archive]).split("\n")) assert.ok(path.startsWith("package/") && !path.split("/").includes(".."));
  for (const line of command("tar", ["-tvzf", archive]).split("\n")) assert.ok(/^[-d]/.test(line));
  const folder = join(scratch, name);
  mkdirSync(folder);
  command("tar", ["-xzf", archive, "-C", folder]);
  const root = join(folder, "package");
  const metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(metadata.name, expectedName);
  return { root, folder, metadata, hash };
}
function link(pack, overrides = {}) {
  for (const name of Object.keys({ ...pack.metadata.dependencies, ...pack.metadata.peerDependencies })) {
    const source = overrides[name] ?? join(resolve(dependencyArg), name);
    if (!existsSync(source)) {
      assert.ok(pack.metadata.peerDependenciesMeta?.[name]?.optional);
      continue;
    }
    const target = join(pack.folder, "node_modules", name);
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(source, target, "dir");
  }
}
try {
  const wp = unpack(worldArg, "world", "@plasius/gpu-world-generator", worldPin);
  const web = unpack(webArg, "web", "@plasius/game-audio-web", webPin);
  const core = unpack(coreArg, "core", "@plasius/game-audio", corePin);
  link(wp); link(web, { "@plasius/game-audio": core.root }); link(core);
  const world = await import(pathToFileURL(join(wp.root, "dist/index.js")).href);
  const spatial = await import(pathToFileURL(join(packageRoot, "dist/index.js")).href);
  const M = world.VoxelMaterial, revision = "fixture-acoustic-cave-v2";
  const geo = (x, z, y, patch = {}) => ({
    address: { x, z, y }, surfaceElevationM: 0, bedrock: "limestone", faultPermille: 0, karstPermille: 800, volcanicPermille: 0,
    waterTableElevationM: null, supportPermille: 700, depositMaterialIds: [5], ...patch,
  });
  const cave = await world.bakeWorldSubterraneanIndexV2({ schemaVersion: 2, worldId: "origin-shard", atlasRevision: revision,
    generatorVersion: "0.2.0", geologySeed: 7, geologyHash: "a".repeat(64), minimumFormationPermille: 600, minimumSupportPermille: 500,
    cells: [geo(9999, 100, 247), geo(0, 100, 247, { supportPermille: 200 }), geo(0, 100, 248)] });
  async function source(cx, cy, cz) {
    const chunk = world.materializeVoxelChunk({ key: { seed: 42, cx, cy, cz }, spec: { sizeX: 10, sizeY: 32, sizeZ: 10, voxelSize: 1 }, climate: "underground" });
    chunk.density.fill(0.5); chunk.materials.fill(M.Rock);
    const source = { schemaVersion: 2, worldId: "origin-shard", atlasRevision: revision, editRevision: 3,
      localZone: world.worldPositionToWorldAddress(cx * 10 + 5, cz * 10 + 5).localZone, slabY: cy, chunk,
      editableMask: new Uint8Array(chunk.density.length).fill(1) };
    return { source, expectedEditRevision: 3, expectedSourceHash: await world.hashWorldCityPreviewSourceV2(source) };
  }
  const physical = await world.previewWorldCavePhysicalMaterializationV2({
    schemaVersion: 2, atlasRevision: revision, index: cave, expectedIndexHash: cave.contentHash,
    sources: await Promise.all([source(9999,-2,100),source(0,-2,100),source(0,-1,100)]),
    selectedNodeIds: cave.nodes.map(n => n.id), roomWidthCells: 4, roomHeightCells: 2, passageWidthCells: 2, passageHeightCells: 2,
    cuttableMaterials: [M.Rock], supportMaterials: [M.Cobble],
    supports: [{nodeId:"cave-0-100-247",offsetX:-2,offsetZ:-2,materialId:M.Cobble}],
    maxCarvedCells: 2000, maxCutCells: 2000, maxSupportCells: 16, maxColliderFaces: 20000,
  });
  assert.equal(physical.cutCells,128);
  const loaded = new Map(physical.slabs.map(s => [s.slabId,s.chunk]));
  function grid(missing) {
    return { origin:[0,0,0],cellSizeMeters:1,wrapXMeters:100000,
      readCell(x,y,z) {
        const cx=Math.floor(x/10),cy=Math.floor(y/32),cz=Math.floor(z/10);
        const id=`${cx}:${cy}:${cz}`;
        const chunk=missing===id?undefined:loaded.get(id);
        if(!chunk)return undefined;
        const offset=x-cx*10+10*(z-cz*10+10*(y-cy*32));
        const material=chunk.materials[offset],density=chunk.density[offset];
        if(material===M.Air&&density<0)return {kind:"air"};
        if((material===M.Rock||material===M.Cobble)&&density>=0)return {kind:"material",material:spatial.DEFAULT_ACOUSTIC_MATERIALS.stone};
        return undefined;
      },
    };
  }
  const west=[99995.5,-34.5,1005.5],above=[4.6,-30.5,1005.5],east=[5.5,-34.5,1005.5];
  const sample=(listener,emitter,patch={})=>spatial.sampleResidentVoxelAcoustics({listener,emitter,grid:grid(),...patch});
  const cases={
    near:sample([99996.5,-34.5,1005.5],west),
    seam:sample([0.5,-34.5,1005.5],west),
    far:sample(east,west),
    turn:sample(east,west,{listenerRight:[-1,0,0]}),
    openShaft:sample(east,above),
    grazing:sample([3.5,-34.5,1005.5],above),
    occluded:sample(west,above),
    missing:sample(west,east,{grid:grid("0:-2:100")}),
    disabled:sample(west,east,{grid:grid("0:-2:100"),enabled:false}),
  };
  for(const key of ["near","seam","far","turn","openShaft"]){
    assert.equal(cases[key].status,"sampled");assert.equal(cases[key].materialRuns.length,0);
  }
  assert.ok(cases.near.estimate.gain>cases.seam.estimate.gain&&cases.seam.estimate.gain>cases.far.estimate.gain);
  assert.equal(cases.far.estimate.pan,-1);assert.equal(cases.turn.estimate.pan,1);
  assert.equal(cases.grazing.status,"sampled");
  assert.ok(cases.grazing.materialRuns.length>0&&cases.grazing.estimate.gain>0&&cases.grazing.estimate.gain<cases.openShaft.estimate.gain);
  assert.equal(cases.occluded.status,"sampled");
  assert.ok(cases.occluded.materialRuns.length>0);
  assert.ok(cases.occluded.estimate.gain<cases.openShaft.estimate.gain);
  assert.equal(cases.missing.status,"unavailable");assert.equal(cases.missing.estimate.gain,0);
  assert.equal(cases.disabled.status,"disabled");assert.ok(cases.disabled.estimate.gain>0);

  // Actual native OfflineAudioContext nodes, via the published web runtime's
  // injectable context port. Offline scheduling is not a browser gesture test.
  const browserSource = `
import { createWebAudioRuntime } from ${JSON.stringify(join(web.root,"dist/index.js"))};
const cases=${JSON.stringify(cases)};
function noiseWav(){
  const sr=48000, count=sr/4, bytes=new ArrayBuffer(44+count*2), v=new DataView(bytes);
  const ascii=(offset,s)=>{for(let i=0;i<s.length;i++)v.setUint8(offset+i,s.charCodeAt(i));};
  ascii(0,"RIFF");v.setUint32(4,36+count*2,true);ascii(8,"WAVE");ascii(12,"fmt ");
  v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,sr,true);
  v.setUint32(28,sr*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);ascii(36,"data");v.setUint32(40,count*2,true);
  let state=719;
  for(let i=0;i<count;i++){state=(Math.imul(state,1664525)+1013904223)>>>0;v.setInt16(44+2*i,Math.round(((state/4294967296)*2-1)*7000),true);}
  return bytes;
}
const results={};
async function render(key,estimate,enabled,stopBeforeRender){
  const sampleRate=48000, offline=new OfflineAudioContext(2,sampleRate*2,sampleRate);
  const context={state:"running",get currentTime(){return offline.currentTime;},destination:offline.destination,
    createGain:()=>offline.createGain(),createBufferSource:()=>offline.createBufferSource(),
    createBiquadFilter:()=>offline.createBiquadFilter(),createStereoPanner:()=>offline.createStereoPanner(),
    createDynamicsCompressor:()=>offline.createDynamicsCompressor(),decodeAudioData:bytes=>offline.decodeAudioData(bytes),
    resume:async()=>{},close:async()=>{}};
  const audio=createWebAudioRuntime({featureEnabled:true,flags:{sfxOcclusion:enabled},contextFactory:()=>context,fetchAsset:async()=>noiseWav(),now:()=>1000});
  if((await audio.activate(false)).status!=="waiting-for-user-activation")throw Error("activation gate");
  if((await audio.activate(true)).status!=="ready")throw Error("offline activation");
  const command={type:"play",commandId:"fixture-ambient",category:"sfx",priority:"normal",issuedAtEpochMs:1000,
    asset:{assetId:"fixture-nonmusical-noise",kind:"buffer",uri:"/fixture-noise.wav"},bus:"ambient",loop:true,gain:0.5,spatial:cases.near.estimate};
  const played=await audio.execute(command);if(played.status!=="played")throw Error("play "+played.status);
  if(stopBeforeRender)audio.stopAll();else audio.updateSpatial(command.commandId,estimate);
  const buffer=await offline.startRendering();
  function rms(channel){const data=buffer.getChannelData(channel);let n=0;for(let i=sampleRate*1.3;i<sampleRate*1.9;i++)n+=data[i]*data[i];return Math.sqrt(n/(sampleRate*0.6));}
  const both=Math.hypot(rms(0),rms(1));
  let energy=0,difference=0;
  for(let channel=0;channel<2;channel++){const data=buffer.getChannelData(channel);
    for(let i=sampleRate*1.3+1;i<sampleRate*1.9;i++){energy+=data[i]*data[i];difference+=(data[i]-data[i-1])**2;}}
  results[key]={left:rms(0),right:rms(1),both,highFrequencyRatio:energy>0?Math.sqrt(difference/energy):0,stopped:stopBeforeRender};
  await audio.dispose();
}
(async()=>{
  for(const [key,result] of Object.entries(cases)){
    // Host gates incomplete enabled paths by stopping existing sound, not by
    // assuming smoothing a gain to zero is instantaneous in published WebAudio.
    await render(key,result.estimate,key!=="disabled",result.status==="unavailable"||result.status==="budget-exhausted");
  }
  document.getElementById("result").textContent=btoa(JSON.stringify(results));
})().catch(error=>document.getElementById("result").textContent="ERROR:"+error.message);
`;
  const browserEntry=join(scratch,"browser-entry.js");
  writeFileSync(browserEntry,browserSource);
  const bundle=join(scratch,"browser-bundle.js");
  await build({entryPoints:[browserEntry],bundle:true,platform:"browser",format:"iife",outfile:bundle});
  const html=join(scratch,"index.html");
  writeFileSync(html,`<!doctype html><html><body><pre id="result">PENDING</pre><script>${readFileSync(bundle,"utf8")}</script></body></html>`);
  const { chromium: launcher } = await import(pathToFileURL(join(resolve(playwrightDir), "index.mjs")).href);
  const browser = await launcher.launch({ executablePath:resolve(chromium),headless:true,args:["--single-process","--disable-gpu","--disable-background-networking"] });
  let encoded;
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(html).href);
    await page.waitForFunction(()=>globalThis.document.getElementById("result").textContent!=="PENDING",undefined,{timeout:30000});
    encoded=await page.locator("#result").textContent();
  } finally { await browser.close(); }
  assert.ok(encoded&&!encoded.startsWith("ERROR")&&encoded!=="PENDING",`browser result ${encoded}`);
  const signal=JSON.parse(Buffer.from(encoded,"base64").toString("utf8"));
  assert.ok(signal.near.both>signal.seam.both&&signal.seam.both>signal.far.both);
  assert.ok(signal.far.left>signal.far.right*5);
  assert.ok(signal.turn.right>signal.turn.left*5);
  assert.ok(signal.grazing.both>0&&signal.grazing.both<signal.openShaft.both);
  assert.ok(signal.grazing.highFrequencyRatio<signal.openShaft.highFrequencyRatio*0.6);
  assert.ok(signal.occluded.both<signal.openShaft.both*0.1);
  assert.equal(signal.missing.both,0);
  assert.ok(signal.disabled.both>0);
  const report={qualification:"native-voxel-acoustic-consumer-offline",worldArchiveHash:wp.hash,webArchiveHash:web.hash,coreArchiveHash:core.hash,
    webVersion:web.metadata.version,coreVersion:core.metadata.version,spatialEntryHash:sha(readFileSync(join(packageRoot,"dist/index.js"))),
    physicalCaveHash:physical.previewHash,caveColliderFaces:physical.collisionFaceCount,cases,signal,
    originalCue:"deterministic non-musical noise PCM; no fetched content",remaining:["real-gesture-device-listening","host-geometry-adapter-integration"]};
  const output=JSON.stringify(report,null,2)+"\n";
  if(reportArg)writeFileSync(resolve(reportArg),output);
  process.stdout.write(output);
} finally { rmSync(scratch,{recursive:true,force:true}); }
