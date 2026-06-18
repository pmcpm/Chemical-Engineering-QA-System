import React, { useEffect, useRef } from 'react';
import cytoscape from 'cytoscape';
import { Empty } from 'antd';

interface GraphPanelProps {
  graphData?: {
    nodes: { id: string; label: string; type: 'entity' | 'triple' }[];
    edges: { source: string; target: string; label: string; tripleId?: string }[];
  };
  highlightTripleId?: string | null; // 需要高亮的三元组 (比如由行内点击 [T1] 触发)
}

export const GraphPanel: React.FC<GraphPanelProps> = ({ graphData, highlightTripleId }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const cyRef = useRef<cytoscape.Core | null>(null);

  useEffect(() => {
    if (!containerRef.current || !graphData || graphData.nodes.length === 0) {
      return;
    }

    // 格式化 Cytoscape 元素
    const elements: cytoscape.ElementDefinition[] = [];

    // 添加节点
    graphData.nodes.forEach(node => {
      elements.push({
        data: { 
          id: node.id, 
          label: node.label,
          type: node.type
        }
      });
    });

    // 添加边：合并同一对节点之间重复的同名关系，避免子图里出现多条完全重叠连接
    const edgeMap = new Map<string, { source: string; target: string; label: string; tripleIds: Set<string> }>();
    graphData.edges.forEach((edge) => {
      const key = `${edge.source}|||${edge.target}|||${edge.label}`;
      const current = edgeMap.get(key);
      if (current) {
        if (edge.tripleId) current.tripleIds.add(edge.tripleId);
      } else {
        edgeMap.set(key, {
          source: edge.source,
          target: edge.target,
          label: edge.label,
          tripleIds: new Set(edge.tripleId ? [edge.tripleId] : []),
        });
      }
    });

    Array.from(edgeMap.values()).forEach((edge, idx) => {
      const tripleIds = Array.from(edge.tripleIds);
      elements.push({
        data: {
          id: `edge-${idx}`,
          source: edge.source,
          target: edge.target,
          label: edge.label,
          tripleId: tripleIds[0] || '',
          tripleIds: `|${tripleIds.join('|')}|`,
        }
      });
    });

    // 初始化 Cytoscape
    const cy = cytoscape({
      container: containerRef.current,
      elements: elements,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': '#0284c7', // brand slate blue
            'label': 'data(label)',
            'color': '#1e293b',
            'font-size': '12px',
            'text-valign': 'center',
            'text-halign': 'center',
            'width': '65px',
            'height': '65px',
            'border-width': '2px',
            'border-color': '#0369a1',
            'text-wrap': 'wrap',
            'text-max-width': '60px',
            // 美化学术圆形节点样式
            'background-opacity': 0.15,
            'font-weight': 'bold',
          }
        },
        {
          selector: 'node[type="entity"]',
          style: {
            'background-color': '#0e90eb',
            'background-opacity': 0.12,
            'border-color': '#bae0fd',
            'border-width': '3px',
            'color': '#074e85',
            'width': '75px',
            'height': '75px',
          }
        },
        {
          selector: 'edge',
          style: {
            'width': 2,
            'line-color': '#cbd5e1',
            'target-arrow-color': '#94a3b8',
            'target-arrow-shape': 'triangle',
            'curve-style': 'bezier',
            'label': 'data(label)',
            'font-size': '10px',
            'color': '#475569',
            'text-background-opacity': 0.85,
            'text-background-color': '#ffffff',
            'text-background-padding': '3px',
            'text-background-shape': 'roundrectangle',
          }
        },
        // 高亮样式
        {
          selector: '.highlighted-node',
          style: {
            'background-color': '#ef4444',
            'background-opacity': 0.25,
            'border-color': '#ef4444',
            'border-width': '4px',
            'transition-property': 'background-color, border-color',
            'transition-duration': 0.3,
          }
        },
        {
          selector: '.highlighted-edge',
          style: {
            'width': 4,
            'line-color': '#ef4444',
            'target-arrow-color': '#ef4444',
            'color': '#b91c1c',
            'font-weight': 'bold',
            'transition-property': 'line-color, width',
            'transition-duration': 0.3,
          }
        }
      ],
      layout: {
        name: 'cose',
        idealEdgeLength: () => 140,
        nodeOverlap: 20,
        refresh: 20,
        fit: true,
        padding: 40,
        randomize: false,
        componentSpacing: 100,
        nodeRepulsion: () => 400000,
        edgeElasticity: () => 100,
        nestingFactor: 5,
        gravity: 80,
        numIter: 1000,
        initialTemp: 200,
        coolingFactor: 0.95,
        minTemp: 1.0
      } as any
    });

    // 监听布局完毕事件，确保物理排版结束后完美聚焦自适应居中，节点一个也不少、边一条也不折
    cy.on('layoutstop', () => {
      cy.animate({
        fit: {
          eles: cy.elements(),
          padding: 45
        }
      }, {
        duration: 350
      });
    });

    cyRef.current = cy;

    return () => {
      if (cyRef.current) {
        cyRef.current.destroy();
        cyRef.current = null;
      }
    };
  }, [graphData]);

  // 处理属性联动高亮
  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || !graphData) return;

    // 清除一切历史高亮
    cy.elements().removeClass('highlighted-nodeHighlighted highlighted-edge highlighted-node');

    if (highlightTripleId) {
      const matchEdges = cy.edges().filter(edge => {
        const ids = String(edge.data('tripleIds') || '');
        return edge.data('tripleId') === highlightTripleId || ids.includes(`|${highlightTripleId}|`);
      });
      if (matchEdges.length > 0) {
        matchEdges.addClass('highlighted-edge');
        const sourceNode = matchEdges.sources();
        const targetNode = matchEdges.targets();
        
        sourceNode.addClass('highlighted-node');
        targetNode.addClass('highlighted-node');

        // 动画平滑居中到选定区域
        cy.animate({
          zoom: 1.1,
          center: {
            eles: matchEdges
          }
        }, {
          duration: 400
        });
      }
    } else {
      // 重置视图
      cy.animate({
        fit: {
          eles: cy.elements(),
          padding: 30
        }
      }, {
        duration: 300
      });
    }
  }, [highlightTripleId, graphData]);

  if (!graphData || graphData.nodes.length === 0) {
    return (
      <div className="h-full flex items-center justify-center bg-slate-50 border border-dashed border-gray-200 rounded-2xl">
        <Empty description="等待提问触发 RAG 高真度图谱召回" />
      </div>
    );
  }

  return (
    <div className="h-full w-full relative bg-slate-50 rounded-2xl border border-gray-100 shadow-inner overflow-hidden">
      <div ref={containerRef} className="absolute inset-0" />
      <div className="absolute bottom-3 left-3 bg-white/95 backdrop-blur px-3 py-1.5 rounded-lg border border-gray-100 text-xs text-slate-500 shadow-sm pointer-events-none z-10 flex flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-blue-500" /> 化学实体 (化学名/材料)
        </div>
        <div className="flex items-center gap-1.5 mt-0.5">
          <span className="w-3 h-[2px] bg-slate-300" /> 相关拓扑关联 (关系及条件)
        </div>
        <div className="flex items-center gap-1.5 mt-0.5 text-red-500 font-bold">
          <span className="w-2.5 h-2.5 rounded bg-red-100 border border-red-400" /> [T*] 命中引用链路高亮提示
        </div>
      </div>
    </div>
  );
};
