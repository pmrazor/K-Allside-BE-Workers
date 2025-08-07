// index.ts 수정
import { Router } from 'itty-router';
import articlesRouter from './routes/articles';
import usersRouter from './routes/users';
import manageRouter from './routes/manage';
import { Env } from './types';

const router = Router();

router.options('*', () => {
  return new Response(null, {
    headers: {
      // 'Access-Control-Allow-Origin': 'https://vpoint.co.kr',
      'Access-Control-Allow-Origin': '*', // 실제 프로덕션에서는 프론트엔드 도메인으로 변경
      'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    },
  });
});

router.all('/articles/*', articlesRouter.fetch);
router.all('/users/*', usersRouter.fetch);
router.all('/manage/*', manageRouter.fetch);
router.all('*', () => new Response('404, Not Found', { status: 404 }));

// Workers fetch 핸들러로 export
export default {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
        return router.fetch(request, env, ctx);
    }
};