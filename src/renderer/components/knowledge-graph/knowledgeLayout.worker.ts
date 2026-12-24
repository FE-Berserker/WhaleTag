import { ForceAtlas2Layout } from '@antv/layout';
import type { KnowledgeLayoutRequest, KnowledgeLayoutResponse } from './layoutWorkerProtocol';

const workerScope = globalThis as unknown as {
  onmessage: ((event: MessageEvent<KnowledgeLayoutRequest>) => void) | null;
  postMessage: (message: KnowledgeLayoutResponse) => void;
};

workerScope.onmessage = (event) => {
  void (async () => {
    let layout: ForceAtlas2Layout | null = null;
    let coreLayout: ForceAtlas2Layout | null = null;
    try {
      const data = event.data;
      layout = new ForceAtlas2Layout({
        width: 1000,
        height: 700,
        center: [500, 350],
        nodeSize: (node) => Number(node.size) || 40,
        nodeSpacing: 24,
        // AntV 2.1 disables Barnes-Hut whenever preventOverlap is enabled.
        // Large graphs use screen-sized isolate markers instead of an O(n²)
        // collision pass; small/medium graphs retain exact overlap prevention.
        preventOverlap: data.nodes.length <= 250,
        kr: data.nodes.length > 500 ? 20 : 50,
        kg: 1,
        mode: 'normal',
        barnesHut: data.nodes.length > 250,
        prune: false,
        maxIteration: data.nodes.length > 500 ? 180 : 300,
        minMovement: 1,
        animate: false,
      });
      await layout.execute(data);
      const positions: Record<string, { x: number; y: number }> = {};
      layout.forEachNode((node) => {
        if (Number.isFinite(node.x) && Number.isFinite(node.y)) positions[String(node.id)] = { x: node.x, y: node.y };
      });
      if (Object.keys(positions).length !== data.nodes.length) throw new Error('ForceAtlas2 returned incomplete node coordinates');
      // Barnes-Hut keeps the full graph fast, but it can leave the small
      // connected core collapsed inside the isolate cloud. Refine only that
      // core with exact collision prevention instead of re-enabling the
      // quadratic pass for every isolated node.
      const connectedIds = new Set<string>();
      data.edges.forEach((edge) => {
        connectedIds.add(String(edge.source));
        connectedIds.add(String(edge.target));
      });
      const coreNodes = data.nodes
        .filter((node) => connectedIds.has(String(node.id)))
        .sort((a, b) => b.size - a.size || String(a.id).localeCompare(String(b.id)))
        .slice(0, 60);
      if (data.nodes.length > 250 && coreNodes.length > 1) {
        const coreIds = new Set(coreNodes.map((node) => String(node.id)));
        const coreCenter = coreNodes.reduce((center, node) => ({
          x: center.x + positions[String(node.id)].x / coreNodes.length,
          y: center.y + positions[String(node.id)].y / coreNodes.length,
        }), { x: 0, y: 0 });
        const allCoordinates = Object.values(positions);
        const cloudSpan = Math.max(
          Math.max(...allCoordinates.map((point) => point.x)) - Math.min(...allCoordinates.map((point) => point.x)),
          Math.max(...allCoordinates.map((point) => point.y)) - Math.min(...allCoordinates.map((point) => point.y)),
        );
        coreLayout = new ForceAtlas2Layout({
          width: 400,
          height: 280,
          center: [200, 140],
          nodeSize: (node) => Number(node.size) || 40,
          nodeSpacing: 36,
          preventOverlap: true,
          barnesHut: false,
          kr: 100,
          kg: 1,
          mode: 'normal',
          prune: false,
          maxIteration: 120,
          minMovement: 0.5,
          animate: false,
          seed: 42,
        });
        await coreLayout.execute({
          nodes: coreNodes.map((node) => ({ id: String(node.id), size: node.size })),
          edges: data.edges.filter((edge) => coreIds.has(String(edge.source)) && coreIds.has(String(edge.target))),
        });
        const refined: Record<string, { x: number; y: number }> = {};
        coreLayout.forEachNode((node) => {
          if (Number.isFinite(node.x) && Number.isFinite(node.y)) refined[String(node.id)] = { x: node.x, y: node.y };
        });
        if (Object.keys(refined).length !== coreNodes.length) throw new Error('Core layout returned incomplete coordinates');
        const refinedPoints = Object.values(refined);
        const refinedCenter = {
          x: (Math.min(...refinedPoints.map((point) => point.x)) + Math.max(...refinedPoints.map((point) => point.x))) / 2,
          y: (Math.min(...refinedPoints.map((point) => point.y)) + Math.max(...refinedPoints.map((point) => point.y))) / 2,
        };
        const refinedSpan = Math.max(
          Math.max(...refinedPoints.map((point) => point.x)) - Math.min(...refinedPoints.map((point) => point.x)),
          Math.max(...refinedPoints.map((point) => point.y)) - Math.min(...refinedPoints.map((point) => point.y)),
          1,
        );
        const scale = Math.max(cloudSpan * 0.28, 120) / refinedSpan;
        Object.entries(refined).forEach(([id, point]) => {
          positions[id] = {
            x: coreCenter.x + (point.x - refinedCenter.x) * scale,
            y: coreCenter.y + (point.y - refinedCenter.y) * scale,
          };
        });
      }
      workerScope.postMessage({ positions });
    } catch (error) {
      workerScope.postMessage({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      coreLayout?.destroy();
      layout?.destroy();
    }
  })();
};
