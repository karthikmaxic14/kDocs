-- Jobs sent through the API with a data file (POST /api/v1/generations): how many documents
-- there are is known only once the server has read the file and laid the records out, so a
-- queued job may have total = 0 until then.
ALTER TABLE generation_jobs DROP CONSTRAINT generation_jobs_total_check;
ALTER TABLE generation_jobs ADD CONSTRAINT generation_jobs_total_check CHECK (total >= 0);
