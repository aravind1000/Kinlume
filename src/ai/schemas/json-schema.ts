import { z } from "zod";

/** Explicit JSON Schema adapter for the bounded application output schemas. */
export function generationSchema(schema: z.ZodType<unknown>): Record<string, unknown> {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) return generationSchema(schema._def.innerType);
  if (schema instanceof z.ZodNullable) return { anyOf: [generationSchema(schema.unwrap()), { type: "null" }] };
  if (schema instanceof z.ZodObject) {
    const entries = Object.entries(schema.shape) as [string, z.ZodType<unknown>][];
    return { type: "object", properties: Object.fromEntries(entries.map(([key, value]) => [key, generationSchema(value)])), required: entries.filter(([, value]) => !value.isOptional()).map(([key]) => key), additionalProperties: false };
  }
  if (schema instanceof z.ZodArray) return { type: "array", items: generationSchema(schema.element), ...(schema._def.minLength ? { minItems: schema._def.minLength.value } : {}), ...(schema._def.maxLength ? { maxItems: schema._def.maxLength.value } : {}) };
  if (schema instanceof z.ZodEnum) return { type: "string", enum: schema.options };
  if (schema instanceof z.ZodLiteral) return { type: typeof schema.value, enum: [schema.value] };
  if (schema instanceof z.ZodBoolean) return { type: "boolean" };
  if (schema instanceof z.ZodNumber) return { type: schema.isInt ? "integer" : "number" };
  if (schema instanceof z.ZodString) return { type: "string", ...(schema.minLength !== null ? { minLength: schema.minLength } : {}), ...(schema.maxLength !== null ? { maxLength: schema.maxLength } : {}) };
  throw new Error("Unsupported structured AI schema");
}
