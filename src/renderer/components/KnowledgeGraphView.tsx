import type { FileCellData } from './file-cell';
import { KnowledgeNetworkView } from './knowledge-graph/KnowledgeNetworkView';

interface KnowledgeGraphViewProps {
  data: FileCellData;
}

/** The knowledge graph perspective: the ECharts tag network and its semantic relations. */
export default function KnowledgeGraphView({ data }: KnowledgeGraphViewProps) {
  return <KnowledgeNetworkView data={data} />;
}
