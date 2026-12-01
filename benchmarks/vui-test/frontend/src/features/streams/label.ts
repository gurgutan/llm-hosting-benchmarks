export function streamLabel(name: string): string {
  const fields = name.matchAll(/(?:^\{|,)\s*([^=,{}"\s]+)=("(?:[^"\\]|\\.)*")/g);
  for (const [, key, value] of fields) {
    if (key !== "container_cluster") continue;
    try {
      const cluster: unknown = JSON.parse(value);
      return typeof cluster === "string" && cluster.length > 0 ? cluster : name;
    } catch {
      return name;
    }
  }
  return name;
}
