import { Router } from 'express';
import * as userController from '../controllers/user.controller';
import { authMiddleware, roleMiddleware } from '../middlewares/auth.middleware';
import { uploadAvatar } from '../middlewares/upload.middleware';
import { getAssociationHonors } from '../controllers/association-honors.controller';
import { syncMyOjAccounts } from '../controllers/association-oj-bindings.controller';
import { confirmMemberImport, downloadMemberTemplate, previewMemberImport } from '../controllers/member-workbook.controller';
import { uploadImportWorkbook } from '../utils/import-workbook';

const router = Router();

// 普通用户只使用协会官网认证；本地密码仅对明确配置的系统账号开放。
router.post('/login', userController.login);
router.post('/send-code', userController.sendLoginCode);
router.post('/system-login', userController.systemLogin);

// GET /users - 获取列表(带筛选)
router.get('/', authMiddleware, userController.getUsers);

// POST /users - 新增用户
router.post('/', authMiddleware, roleMiddleware(['Teacher', 'Captain','Vice-Captain', 'Student-Coach']), userController.createUser);

// POST /users/batch - 批量导入
const importManagers = roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']);
router.post('/batch', authMiddleware, importManagers, userController.batchImportUsers);
router.get('/batch/template', authMiddleware, importManagers, downloadMemberTemplate);
router.post('/batch/preview', authMiddleware, importManagers, uploadImportWorkbook, previewMemberImport);
router.post('/batch/import', authMiddleware, importManagers, uploadImportWorkbook, confirmMemberImport);

// PUT /users/batch/team - 批量调整集训队分队
router.put('/batch/team', authMiddleware, roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']), userController.batchUpdateTrainingTeam);
router.put('/batch/membership', authMiddleware, roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']), userController.batchUpdateMembers);

// GET /users/export/active - 获取现役队员导出数据
router.get('/export/active', authMiddleware, roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']), userController.getActiveUsersForExport);

// PUT /users/:id - 更新用户
router.put('/:id', authMiddleware, roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']), userController.updateUser);

// DELETE /users/:studentId - 删除用户
router.delete('/:studentId', authMiddleware, roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']), userController.deleteUser);

// 获取个人信息 (必须加 authMiddleware)
router.get('/profile', authMiddleware, userController.getUserProfile);
router.post('/oj-bindings/sync', authMiddleware, syncMyOjAccounts);
router.put('/oj-bindings/vjudge', authMiddleware, userController.updateVjudgeAccount);
router.get('/:id/association-honors', authMiddleware, getAssociationHonors);

// 根据id获取用户展示信息
router.get('/:id', authMiddleware, userController.getUserById);

// [新增] 用户修改自己的密码
router.post('/update-password', authMiddleware, userController.updatePassword);

// [新增] 管理员重置他人密码 (需要 Teacher 或 Captain 权限)
router.post('/reset-password', authMiddleware, roleMiddleware(['Teacher', 'Captain', 'Vice-Captain', 'Student-Coach']), userController.resetUserPassword);

// 用户上传头像
router.post('/avatar', authMiddleware, uploadAvatar.single('avatar'), userController.uploadAvatar);

export default router;
