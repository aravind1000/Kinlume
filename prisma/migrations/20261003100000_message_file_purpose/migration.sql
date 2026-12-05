-- Add and commit the enum value before constraints use it in the next migration.
ALTER TYPE "StoragePurpose" ADD VALUE 'MESSAGE_FILE';
