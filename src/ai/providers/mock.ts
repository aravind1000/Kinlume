import type { AIProvider, StructuredGenerationRequest, StructuredGenerationResult } from "./provider";

export class MockAIProvider implements AIProvider {
  readonly name = "mock";

  async generateStructured<T>(
    request: StructuredGenerationRequest<T>,
  ): Promise<StructuredGenerationResult<T>> {
    const startedAt = performance.now();
    return {
      data: request.schema.parse(request.fallback()),
      provider: this.name,
      model: "deterministic-rules-v1",
      fallbackUsed: true,
      durationMs: Math.round(performance.now() - startedAt),
    };
  }
}
