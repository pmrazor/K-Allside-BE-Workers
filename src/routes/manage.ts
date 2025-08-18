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
        return new Response('구독 업데이트가 완료되었습니다.');
    } catch (error) {
        await client.query('ROLLBACK');
        console.error("구독 오류:", error);
        return new Response('서버 오류가 발생하였습니다.', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

router.put('/nickname', withAuth, async (request: IRequest & { user?: UserInfo }, env: Env) => {
  if (!request.user) {
    return new Response('Unauthorized', { status: 401 });
  }

  const { userId } = request.user;
  const { nickname }: { nickname: string } = await request.json();

  // 닉네임 유효성 검사
  if (!nickname || nickname.trim().length === 0) {
    return new Response('닉네임이 필요합니다.', { status: 400 });
  }

  if (nickname.length > 20) {
    return new Response('닉네임은 20자를 초과할 수 없습니다.', { status: 400 });
  }

  const trimmedNickname = nickname.trim();

  const client = new Client({ connectionString: env.DB.connectionString });

  try {
    await client.connect();

    // 현재 사용자 정보 조회
    const { rows: currentUser } = await client.query(
      "SELECT nickname FROM users WHERE id = $1",
      [userId]
    );

    if (currentUser.length === 0) {
      return new Response('사용자를 찾을 수 없습니다.', { status: 404 });
    }

    // 현재 닉네임과 같은지 확인
    if (currentUser[0].nickname === trimmedNickname) {
      return new Response('현재 닉네임과 동일합니다.', { status: 400 });
    }

    // 닉네임 중복 확인
    const { rows: existingUsers } = await client.query(
      "SELECT 1 FROM users WHERE nickname = $1 AND id != $2 LIMIT 1",
      [trimmedNickname, userId]
    );

    if (existingUsers.length > 0) {
      return new Response('이미 사용중인 닉네임입니다.', { status: 409 });
    }

    // 닉네임 업데이트
    await client.query(
      "UPDATE users SET nickname = $1, updated_time = CURRENT_TIMESTAMP WHERE id = $2",
      [trimmedNickname, userId]
    );

    // 성공 응답
    return new Response(JSON.stringify({
      message: '닉네임이 성공적으로 변경되었습니다.',
      nickname: trimmedNickname
    }), {
      headers: { 'Content-Type': 'application/json' }
    });

  } catch (error) {
    console.error("닉네임 변경 오류:", error);
    return new Response('서버 오류가 발생하였습니다.', { status: 500 });
  } finally {
    if (client) await client.end();
  }
});

export default router;