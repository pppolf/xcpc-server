import { Router } from 'express';
import {
  getTrainings, getTrainingDetail, createTraining, refreshTraining, deleteTraining, updateTraining,
  getProblemSetterOptions, updateTrainingSyncSettings,
} from '../controllers/training.controller';
import { downloadTrainingTemplate, previewTrainingImport, importTrainingData } from '../controllers/training-import.controller';
import { uploadImportWorkbook } from '../utils/import-workbook';
import { authMiddleware, roleMiddleware } from '../middlewares/auth.middleware';

const router = Router();
const trainingManagers = roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']);

router.get('/', authMiddleware, getTrainings);
router.get('/problem-setter-options', authMiddleware, trainingManagers, getProblemSetterOptions);
router.get('/:id', authMiddleware, getTrainingDetail);
router.post('/', authMiddleware, trainingManagers, createTraining);
router.post('/:id/refresh', authMiddleware, trainingManagers, refreshTraining);
router.delete('/:id', authMiddleware, trainingManagers, deleteTraining);
router.put('/:id', authMiddleware, trainingManagers, updateTraining);
router.put('/:id/sync-settings', authMiddleware, trainingManagers, updateTrainingSyncSettings);
router.get('/:id/import/template', authMiddleware, trainingManagers, downloadTrainingTemplate);
router.post('/:id/import/preview', authMiddleware, trainingManagers, uploadImportWorkbook, previewTrainingImport);
router.post('/:id/import', authMiddleware, trainingManagers, (req, res, next) => {
  if (req.is('multipart/form-data')) return uploadImportWorkbook(req, res, next);
  next();
}, importTrainingData);

export default router;
