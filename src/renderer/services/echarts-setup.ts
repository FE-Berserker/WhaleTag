import * as echarts from 'echarts/core';
import {
  BarChart,
  GraphChart,
  HeatmapChart,
  SunburstChart,
  TreeChart,
  TreemapChart,
} from 'echarts/charts';
import {
  AriaComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
} from 'echarts/components';
import { LabelLayout } from 'echarts/features';
import { CanvasRenderer, SVGRenderer } from 'echarts/renderers';

// The plugin registers its own wordCloud model, view and layout.
import 'echarts-wordcloud';

// Register once at module load. Idempotent — multiple importers share the
// same registration. Each call adds to echarts' internal registry; nothing
// in here is destructive.
//
// Charts used across Whale:
//  - TagCloudView:    `wordCloud` (via echarts-wordcloud layout) + `heatmap`
//  - FolderVizView:   `treemap` + `sunburst` + `tree` (tree/radial modes)
//                      + `graphic` (center-label overlay)
//  - CalendarView:    `bar` (12 month preview in YearView)
//
// Renderers:
//  - CanvasRenderer is the default for everything except CalendarView, which
//    opts in to SVG via `opts.renderer: 'svg'`. Registering both is cheap
//    (~60 KB) and removes a "which-renderer" coupling.
// Keep LinesChart out of this registry while on ECharts 5. Its default
// tooltip is affected by GHSA-fgmj-fm8m-jvvx (docs/13 §13).
echarts.use([
  BarChart,
  GraphChart,
  HeatmapChart,
  SunburstChart,
  TreeChart,
  TreemapChart,
  AriaComponent,
  GraphicComponent,
  GridComponent,
  LegendComponent,
  TitleComponent,
  TooltipComponent,
  VisualMapComponent,
  LabelLayout,
  CanvasRenderer,
  SVGRenderer,
]);

export { echarts };
