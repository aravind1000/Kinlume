-- Additive provider identity; no user data or existing AI audit rows change.
ALTER TYPE "AIProviderType" ADD VALUE IF NOT EXISTS 'GEMINI';
