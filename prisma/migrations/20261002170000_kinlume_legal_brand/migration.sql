BEGIN;

-- The Kinlume brand-only legal revision is additive. Historical document hashes
-- and member acceptance records remain unchanged; members must explicitly
-- accept the new versions through the existing legal review flow.
INSERT INTO "LegalDocumentVersion" (
    "id", "kind", "version", "contentHash", "effectiveAt", "createdAt"
)
VALUES
    (
        'legal-terms-2026-10-02',
        'TERMS',
        '2026-10-02',
        'ce17396a42fe37a1d6b52e9c815dc2b0d699874407b494767ccb664856bfcf53',
        TIMESTAMP '2026-10-02 00:00:00',
        TIMESTAMP '2026-10-02 00:00:00'
    ),
    (
        'legal-privacy-2026-10-02',
        'PRIVACY',
        '2026-10-02',
        'f14419fe6c39c04a998114b40a7288874161f319e9cfd5565d82ec4d2546904b',
        TIMESTAMP '2026-10-02 00:00:00',
        TIMESTAMP '2026-10-02 00:00:00'
    );

COMMIT;
