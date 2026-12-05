-- CHECK accepts UNKNOWN; make an unvalidated file explicitly inadmissible.
ALTER TABLE "StorageObject" ADD CONSTRAINT "StorageObject_file_validation_required_check"
  CHECK ("purpose" <> 'MESSAGE_FILE' OR "sanitizerVersion" IS NOT NULL);
