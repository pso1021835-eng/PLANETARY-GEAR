importScripts(
  'carrier-geometry.js?v=t29-1', 'bearings.js?v=thk-ra-rau-1', 'engine.js?v=t22b-2',
  'viewer3d.js?v=bom1-1', 'checks.js?v=t29-1', 'recommend-v2.js?v=t32-1'
);

self.onmessage = async ({ data: { design, spec, exhaustive } }) => {
  try {
    const result = await PGDRecommendV2.run(design, spec, {
      E: PGD, C: PGDChecks, PG: PGD3D, bearings: PGDBearings.crossRoller,
    }, {
      exhaustive: !!exhaustive,
      onProgress: progress => self.postMessage({ progress }),
    });
    const recommendations = result.recommendations.map(({ R, cand, bs, opts, failKeys, ...row }) => row);
    self.postMessage({ result: { ...result, recommendations } });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
