import express from 'express';
import { dispatchN8nAction } from './n8nGatewayCore.ts';

export const n8nGatewayRouter = express.Router();
n8nGatewayRouter.post('/dispatch', async (req, res) => {
  const result = await dispatchN8nAction(req.body, req.header('authorization') || '');
  return res.status(result.status).json(result.body);
});
