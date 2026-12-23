const express = require('express');
const { Queue } = require('bullmq');
const { redisConnectionConfig } = require('../config/redis');

const router = express.Router();
const webhookQueue = new Queue('webhook-deliveries', { connection: redisConnectionConfig });

router.get('/stats', async (_req, res, next) => {
  try {
    const counts = await webhookQueue.getJobCounts(
      'waiting',
      'active',
      'completed',
      'failed',
      'delayed'
    );
    return res.json({ queue: 'webhook-deliveries', counts });
  } catch (err) {
    return next(err);
  }
});

router.get('/dlq', async (_req, res, next) => {
  try {
    const failedJobs = await webhookQueue.getFailed(0, 50);
    const items = failedJobs.map((job) => ({
      job_id: job.id,
      name: job.name,
      attempts_made: job.attemptsMade,
      failed_reason: job.failedReason,
      data: job.data,
      timestamp: job.timestamp
    }));
    return res.json({ dlq: items });
  } catch (err) {
    return next(err);
  }
});

router.post('/dlq/:jobId/retry', async (req, res, next) => {
  try {
    const job = await webhookQueue.getJob(req.params.jobId);
    if (!job) {
      return res.status(404).json({ error: 'JOB_NOT_FOUND' });
    }
    await job.retry();
    return res.json({ status: 'REQUEUED', job_id: job.id });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
