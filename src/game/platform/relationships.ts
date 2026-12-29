export interface Graph {
  readonly nodes: readonly string[];
  readonly edges: readonly { readonly from: string; readonly to: string }[];
}
export function relationships(graph: Graph, node: string) {
  const ids = new Set(graph.nodes);
  if (
    ids.size !== graph.nodes.length ||
    !ids.has(node) ||
    graph.edges.some((edge) => !ids.has(edge.from) || !ids.has(edge.to))
  )
    throw Error("Invalid stored graph/node");
  return {
    incoming: graph.edges
      .filter((edge) => edge.to === node)
      .map((edge) => edge.from),
    outgoing: graph.edges
      .filter((edge) => edge.from === node)
      .map((edge) => edge.to),
  };
}
