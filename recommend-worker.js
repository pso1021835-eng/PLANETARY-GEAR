importScripts(
  'carrier-geometry.js?v=t29-1', 'bearings.js?v=thk-ra-rau-1', 'engine.js?v=t22b-2',
  'viewer3d.js?v=bom1-1', 'checks.js?v=t29-1', 'recommend-v2.js?v=d010-12',
  'stage-db.js?v=d010-1', 'limit-db.js?v=limit-1', 'recommend-v3.js?v=limit-1'
);

self.onmessage = async ({ data: { design, spec, exhaustive, engine } }) => {
  try {
    const env = { E: PGD, C: PGDChecks, PG: PGD3D, bearings: PGDBearings.crossRoller, V2: PGDRecommendV2, stageDB: self.PGDStageDB, limitDB: self.PGDLimitDB };
    // D010: 간단 화면 기본 = v3 (1단 DB 기반 역할별 3안), 전문가 화면 = v2
    const fn = engine === 'v3x' ? PGDRecommendV3.explore : (engine === 'v3' ? PGDRecommendV3 : PGDRecommendV2).run;
    const result = await fn(design, spec, env, {
      exhaustive: !!exhaustive,
      onProgress: progress => self.postMessage({ progress }),
    });
    const strip = ({ R, cand, bs, opts, failKeys, ...row }) => row;
    const recommendations = result.recommendations.map(strip);
    const extras = (result.extras || []).map(strip);
    self.postMessage({ result: { ...result, recommendations, extras } });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
