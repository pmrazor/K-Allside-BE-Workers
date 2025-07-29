import { Router, IRequest } from 'itty-router';
import { Client } from 'pg';
import { withAuth } from '../middleware/auth';
import { Env, UserInfo } from '../types';

const router = Router<IRequest>({ base: '/manage' });

// 구독 관리 - 경로에서 /manage 제거, 타입 안전하게 처리
router.post('/subscribe', withAuth, async (request: IRequest & { user?: UserInfo }, env: Env) => {
    // withAuth 미들웨어를 통과했으므로 user 속성이 존재함을 확신
    if (!request.user) {
        return new Response('Unauthorized', { status: 401 });
    }
    
    const { userId } = request.user;
    const { mediaIds }: { mediaIds: number[] } = await request.json();
    
    if (!userId || !Array.isArray(mediaIds)) {
        return new Response('Invalid request payload.', { status: 400 });
    }
    
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        await client.query('BEGIN');
        
        // 1. 기존 구독 정보 삭제
        await client.query("DELETE FROM user_subscriptions WHERE user_id = $1", [userId]);
        
        let finalPoint = 2; // 기본 포인트
        
        if (mediaIds.length > 0) {
            // 2. 새로운 구독 정보 추가
            const insertValues = mediaIds.map((_, i) => `($1, $${i + 2})`).join(',');
            await client.query(
                `INSERT INTO user_subscriptions (user_id, media_id) VALUES ${insertValues}`,
                [userId, ...mediaIds]
            );
            
            // 3. 포인트 평균 계산
            const { rows: pointRows } = await client.query(
                `SELECT AVG(m.point) as average_point FROM user_subscriptions us 
                 JOIN media m ON us.media_id = m.id WHERE us.user_id = $1`,
                [userId]
            );
            
            if (pointRows[0].average_point) {
                finalPoint = Math.round(pointRows[0].average_point);
            }
        }
        
        // 4. 사용자 포인트 업데이트
        await client.query("UPDATE users SET point = $1 WHERE id = $2", [finalPoint, userId]);
        
        await client.query('COMMIT');
        return new Response('Subscription updated successfully.');
    } catch (error) {
        await client.query('ROLLBACK');
        console.error("Subscription Error:", error);
        return new Response('An internal server error occurred.', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

export default router;