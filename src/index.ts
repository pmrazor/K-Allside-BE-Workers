// index.ts 수정
import { Router } from 'itty-router';
import articlesRouter from './routes/articles';
import usersRouter from './routes/users';
import manageRouter from './routes/manage';
import { Env } from './types';


const router = Router();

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