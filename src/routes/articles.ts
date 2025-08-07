import { Router, IRequest } from 'itty-router';
import { Client } from 'pg';
import { Env } from '../types';

const router = Router<IRequest>({ base: '/articles' }); 

const jsonResponse = (data: any, status = 200) => 
    new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': 'https://vpoint.co.kr' }
        // headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' }
    });

// --- Helper: 대표 이미지 URL들과 미디어 ID를 한번에 가져오는 함수 ---
const getRepresentativeImages = async (client: Client, summaryIds: number[]): Promise<Map<number, { imageUrl: string, mediaId: number }>> => {
    if (summaryIds.length === 0) {
        return new Map();
    }

    const placeholders = summaryIds.map((_, i) => `$${i + 1}`).join(',');
    const imageQuery = `
        SELECT st.s_id, mn.image_url as "imageUrl", mn.m_id as "mediaId"
        FROM summary_topic st
        JOIN media_news mn ON st.n_id = mn.id
        WHERE st.s_id IN (${placeholders}) AND mn.image_url IS NOT NULL AND mn.image_url != ''
    `;
    
    const { rows: imageRows } = await client.query(imageQuery, summaryIds);

    const imagesBySummaryId = new Map<number, Array<{ imageUrl: string, mediaId: number }>>();
    for (const row of imageRows) {
        const summaryId = parseInt(row.s_id, 10); 
        
        if (!imagesBySummaryId.has(summaryId)) {
            imagesBySummaryId.set(summaryId, []);
        }
        imagesBySummaryId.get(summaryId)?.push({
            imageUrl: row.imageUrl,
            mediaId: row.mediaId
        });
    }

    const resultMap = new Map<number, { imageUrl: string, mediaId: number }>();
    for (const summaryId of summaryIds) {
        const images = imagesBySummaryId.get(summaryId);
        if (images && images.length > 0) {
            const randomIndex = Math.floor(Math.random() * images.length);
            resultMap.set(summaryId, images[randomIndex]);
        } else {
            resultMap.set(summaryId, { imageUrl: '', mediaId: 0 });
        }
    }
    return resultMap;
};

// --- Helper: 서머리별 포인트 분포를 가져오는 함수 ---
const getPointDistributions = async (client: Client, summaryIds: number[]): Promise<Map<number, number[]>> => {
    if (summaryIds.length === 0) {
        return new Map();
    }

    const placeholders = summaryIds.map((_, i) => `$${i + 1}`).join(',');
    const pointQuery = `
        SELECT st.s_id, m.point
        FROM summary_topic st
        JOIN media_news mn ON st.n_id = mn.id
        JOIN media m ON mn.m_id = m.id
        WHERE st.s_id IN (${placeholders})
    `;
    
    const { rows: pointRows } = await client.query(pointQuery, summaryIds);

    // 각 서머리별로 포인트들을 그룹화
    const pointsBySummaryId = new Map<number, number[]>();
    for (const row of pointRows) {
        const summaryId = parseInt(row.s_id, 10);
        const point = parseInt(row.point, 10);
        
        if (!pointsBySummaryId.has(summaryId)) {
            pointsBySummaryId.set(summaryId, []);
        }
        pointsBySummaryId.get(summaryId)?.push(point);
    }

    // 각 서머리별로 포인트 분포 계산 (0~4 포인트별 개수)
    const resultMap = new Map<number, number[]>();
    for (const summaryId of summaryIds) {
        const points = pointsBySummaryId.get(summaryId) || [];
        const distribution = [0, 0, 0, 0, 0]; // [point0개수, point1개수, point2개수, point3개수, point4개수]
        
        for (const point of points) {
            if (point >= 0 && point <= 4) {
                distribution[point]++;
            }
        }
        
        resultMap.set(summaryId, distribution);
    }
    
    return resultMap;
};

// --- API 4: 최근 6시간 내 인기 태그 Top 10 ---
router.get('/toptags', async (request: IRequest, env: Env) => {
    const category = request.query.category as string | undefined;
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        
        // PostgreSQL에서 배열을 언패킹하고 태그별 빈도를 직접 계산
        let tagsQuery = `
            SELECT 
                unnest(tags) as tag,
                COUNT(*) as count
            FROM summary 
            WHERE created_time BETWEEN NOW() - INTERVAL '6 hours' AND NOW()
            AND queue = 'PROCESSED'
            AND tags IS NOT NULL 
            AND array_length(tags, 1) > 0
        `;
        
        const queryParams: any[] = [];
        if (category) {
            tagsQuery += ` AND c_id = $1`;
            queryParams.push(parseInt(category));
        }
        
        tagsQuery += `
            GROUP BY unnest(tags)
            ORDER BY COUNT(*) DESC
            LIMIT 10
        `;
        
        const { rows: tagRows } = await client.query(tagsQuery, queryParams);
        
        const topTags = tagRows.map(row => ({
            name: row.tag,
            count: parseInt(row.count, 10)
        }));
        
        return jsonResponse(topTags);
        
    } catch (error) {
        console.error('TopTags Error:', error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// --- API 5: 서머리 제목 검색 (페이지네이션) ---
router.get('/search', async (request: IRequest, env: Env) => {
    const query = request.query.q as string | undefined;
    const page = parseInt(request.query.page as string || '0');
    const category = request.query.category as string | undefined;
    const size = 10;
    
    if (!query || query.trim().length === 0) {
        return new Response('Search query is required', { status: 400 });
    }
    
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        
        // 기본 검색 쿼리 (카테고리 없는 경우)
        if (!category) {
            // 카운트 쿼리
            const countQuery = `SELECT COUNT(*) FROM summary WHERE queue = 'PROCESSED' AND name ILIKE $1`;
            const countResult = await client.query(countQuery, [`%${query.trim()}%`]);
            
            // 콘텐츠 쿼리
            const contentQuery = `
                SELECT id, display_id as "displayId", c_id as "category", name, updated_time as "createdTime", watched, liked
                FROM summary
                WHERE queue = 'PROCESSED' AND name ILIKE $1
                ORDER BY updated_time DESC
                LIMIT $2 OFFSET $3
            `;
            const contentResult = await client.query(contentQuery, [`%${query.trim()}%`, size, page * size]);
            
            const totalElements = parseInt(countResult.rows[0].count);
            const summariesOnPage = contentResult.rows;
            
            if (summariesOnPage.length === 0) {
                return jsonResponse({
                    totalPages: 0,
                    totalElements: 0,
                    currentPage: page,
                    isFirst: true,
                    isLast: true,
                    content: [],
                });
            }
            
            // 기본 데이터만 반환 (헬퍼 함수 없이)
            const content = summariesOnPage.map(summary => ({
                displayId: summary.displayId,
                category: summary.category,
                name: summary.name,
                createdTime: summary.createdTime,
                watched: summary.watched,
                liked: summary.liked,
                image: '',
                mediaId: 0,
                points: [0, 0, 0, 0, 0]
            }));
            
            return jsonResponse({
                totalPages: Math.ceil(totalElements / size),
                totalElements: totalElements,
                currentPage: page,
                isFirst: page === 0,
                isLast: page >= Math.ceil(totalElements / size) - 1,
                content: content,
            });
            
        } else {
            // 카테고리가 있는 경우
            const categoryId = parseInt(category);
            
            // 카운트 쿼리
            const countQuery = `SELECT COUNT(*) FROM summary WHERE queue = 'PROCESSED' AND name ILIKE $1 AND c_id = $2`;
            const countResult = await client.query(countQuery, [`%${query.trim()}%`, categoryId]);
            
            // 콘텐츠 쿼리
            const contentQuery = `
                SELECT id, display_id as "displayId", c_id as "category", name, updated_time as "createdTime", watched, liked
                FROM summary
                WHERE queue = 'PROCESSED' AND name ILIKE $1 AND c_id = $2
                ORDER BY updated_time DESC
                LIMIT $3 OFFSET $4
            `;
            const contentResult = await client.query(contentQuery, [`%${query.trim()}%`, categoryId, size, page * size]);
            
            const totalElements = parseInt(countResult.rows[0].count);
            const summariesOnPage = contentResult.rows;
            
            if (summariesOnPage.length === 0) {
                return jsonResponse({
                    totalPages: 0,
                    totalElements: 0,
                    currentPage: page,
                    isFirst: true,
                    isLast: true,
                    content: [],
                });
            }
            
            // 기본 데이터만 반환 (헬퍼 함수 없이)
            const content = summariesOnPage.map(summary => ({
                displayId: summary.displayId,
                category: summary.category,
                name: summary.name,
                createdTime: summary.createdTime,
                watched: summary.watched,
                liked: summary.liked,
                image: '',
                mediaId: 0,
                points: [0, 0, 0, 0, 0]
            }));
            
            return jsonResponse({
                totalPages: Math.ceil(totalElements / size),
                totalElements: totalElements,
                currentPage: page,
                isFirst: page === 0,
                isLast: page >= Math.ceil(totalElements / size) - 1,
                content: content,
            });
        }
        
    } catch (error) {
        console.error('Search Error:', error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// --- API 6: 태그로 서머리 검색 (페이지네이션) ---
router.get('/tag', async (request: IRequest, env: Env) => {
    const tag = request.query.tag as string | undefined;
    const page = parseInt(request.query.page as string || '0');
    const category = request.query.category as string | undefined;
    const size = 10;
    
    if (!tag || tag.trim().length === 0) {
        return new Response('Tag parameter is required', { status: 400 });
    }
    
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        
        // 기본 태그 검색 쿼리 (카테고리 없는 경우)
        if (!category) {
            // 카운트 쿼리 - PostgreSQL 배열에서 특정 값 검색
            const countQuery = `SELECT COUNT(*) FROM summary WHERE queue = 'PROCESSED' AND $1 = ANY(tags)`;
            const countResult = await client.query(countQuery, [tag.trim()]);
            
            // 콘텐츠 쿼리
            const contentQuery = `
                SELECT id, display_id as "displayId", c_id as "category", name, updated_time as "createdTime", watched, liked
                FROM summary
                WHERE queue = 'PROCESSED' AND $1 = ANY(tags)
                ORDER BY updated_time DESC
                LIMIT $2 OFFSET $3
            `;
            const contentResult = await client.query(contentQuery, [tag.trim(), size, page * size]);
            
            const totalElements = parseInt(countResult.rows[0].count);
            const summariesOnPage = contentResult.rows;
            
            if (summariesOnPage.length === 0) {
                return jsonResponse({
                    totalPages: 0,
                    totalElements: 0,
                    currentPage: page,
                    isFirst: true,
                    isLast: true,
                    content: [],
                });
            }
            
            const summaryIds = summariesOnPage.map(s => s.id);
            
            // 이미지와 포인트 분포 가져오기
            const imageMap = await getRepresentativeImages(client, summaryIds);
            const pointMap = await getPointDistributions(client, summaryIds);
            
            const content = summariesOnPage.map(summary => {
                const imageData = imageMap.get(summary.id) || { imageUrl: '', mediaId: 0 };
                const pointDistribution = pointMap.get(summary.id) || [0, 0, 0, 0, 0];
                
                return {
                    displayId: summary.displayId,
                    category: summary.category,
                    name: summary.name,
                    createdTime: summary.createdTime,
                    watched: summary.watched,
                    liked: summary.liked,
                    image: imageData.imageUrl,
                    mediaId: imageData.mediaId,
                    points: pointDistribution
                };
            });
            
            return jsonResponse({
                totalPages: Math.ceil(totalElements / size),
                totalElements: totalElements,
                currentPage: page,
                isFirst: page === 0,
                isLast: page >= Math.ceil(totalElements / size) - 1,
                content: content,
            });
            
        } else {
            // 카테고리가 있는 경우
            const categoryId = parseInt(category);
            
            // 카운트 쿼리
            const countQuery = `SELECT COUNT(*) FROM summary WHERE queue = 'PROCESSED' AND $1 = ANY(tags) AND c_id = $2`;
            const countResult = await client.query(countQuery, [tag.trim(), categoryId]);
            
            // 콘텐츠 쿼리
            const contentQuery = `
                SELECT id, display_id as "displayId", c_id as "category", name, updated_time as "createdTime", watched, liked
                FROM summary
                WHERE queue = 'PROCESSED' AND $1 = ANY(tags) AND c_id = $2
                ORDER BY updated_time DESC
                LIMIT $3 OFFSET $4
            `;
            const contentResult = await client.query(contentQuery, [tag.trim(), categoryId, size, page * size]);
            
            const totalElements = parseInt(countResult.rows[0].count);
            const summariesOnPage = contentResult.rows;
            
            if (summariesOnPage.length === 0) {
                return jsonResponse({
                    totalPages: 0,
                    totalElements: 0,
                    currentPage: page,
                    isFirst: true,
                    isLast: true,
                    content: [],
                });
            }
            
            const summaryIds = summariesOnPage.map(s => s.id);
            
            // 이미지와 포인트 분포 가져오기
            const imageMap = await getRepresentativeImages(client, summaryIds);
            const pointMap = await getPointDistributions(client, summaryIds);
            
            const content = summariesOnPage.map(summary => {
                const imageData = imageMap.get(summary.id) || { imageUrl: '', mediaId: 0 };
                const pointDistribution = pointMap.get(summary.id) || [0, 0, 0, 0, 0];
                
                return {
                    displayId: summary.displayId,
                    category: summary.category,
                    name: summary.name,
                    createdTime: summary.createdTime,
                    watched: summary.watched,
                    liked: summary.liked,
                    image: imageData.imageUrl,
                    mediaId: imageData.mediaId,
                    points: pointDistribution
                };
            });
            
            return jsonResponse({
                totalPages: Math.ceil(totalElements / size),
                totalElements: totalElements,
                currentPage: page,
                isFirst: page === 0,
                isLast: page >= Math.ceil(totalElements / size) - 1,
                content: content,
            });
        }
        
    } catch (error) {
        console.error('Tag Search Error:', error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// --- API 7: 태그 자동완성 제안 ---
router.get('/tag-suggestions', async (request: IRequest, env: Env) => {
    const query = request.query.q as string | undefined;
    const limit = parseInt(request.query.limit as string || '10');
    
    if (!query || query.trim().length === 0) {
        return new Response('Query parameter is required', { status: 400 });
    }
    
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        
        const suggestionsQuery = `
            SELECT 
                tag,
                COUNT(*) as frequency
            FROM (
                SELECT unnest(tags) as tag
                FROM summary 
                WHERE queue = 'PROCESSED'
                AND tags IS NOT NULL 
                AND array_length(tags, 1) > 0
            ) AS tag_data
            WHERE tag ILIKE $1
            GROUP BY tag
            ORDER BY COUNT(*) DESC
            LIMIT $2
        `;
        
        const { rows: suggestionRows } = await client.query(suggestionsQuery, [`%${query.trim()}%`, Math.min(limit, 20)]);
        
        const suggestions = suggestionRows.map(row => ({
            tag: row.tag,
            frequency: parseInt(row.frequency, 10)
        }));
        
        return jsonResponse(suggestions);
        
    } catch (error) {
        console.error('Tag Suggestions Error:', error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// --- API 2: 배너용 오늘 조회수 Top 기사 ---
router.get('/todaytop', async (request: IRequest, env: Env) => {
    const category = request.query.category as string | undefined;
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        let topQuery = `
            SELECT id, display_id as "displayId", c_id as "category", name, watched 
            FROM summary 
            WHERE created_time BETWEEN NOW() - INTERVAL '6 hours' AND NOW()
            AND queue = 'PROCESSED'
        `;
        const queryParams: any[] = [];
        if (category) {
            topQuery += ` AND c_id = $1`;
            queryParams.push(parseInt(category));
        }
        topQuery += ` ORDER BY watched DESC LIMIT 4`;
        const { rows: topSummaries } = await client.query(topQuery, queryParams);
        
        if (topSummaries.length === 0) {
            return jsonResponse([]);
        }
        
        const summaryIds = topSummaries.map(s => s.id);
        
        // 이미지와 포인트 분포를 병렬로 가져오기
        const [imageMap, pointMap] = await Promise.all([
            getRepresentativeImages(client, summaryIds),
            getPointDistributions(client, summaryIds)
        ]);
        
        const dtos = topSummaries.map(summary => {
            const imageData = imageMap.get(summary.id) || { imageUrl: '', mediaId: 0 };
            const pointDistribution = pointMap.get(summary.id) || [0, 0, 0, 0, 0];
            return {
                displayId: summary.displayId,
                category: summary.category,
                name: summary.name,
                image: imageData.imageUrl,
                mediaId: imageData.mediaId,
                points: pointDistribution
            };
        });
        return jsonResponse(dtos);
    } catch (error) {
        console.error('TodayTop Error:', error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// --- API 3: 최신 기사 목록 (페이지네이션) ---
router.get('/recent', async (request: IRequest, env: Env) => {
    const page = parseInt(request.query.page as string || '0');
    const category = request.query.category as string | undefined;
    const size = 10;
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        const conditions: string[] = [
            "created_time >= NOW() - INTERVAL '2 days'",
            "queue = 'PROCESSED'"
        ];
        const queryParams: any[] = [];
        let paramIndex = 1;
        if (category) {
            conditions.push(`c_id = $${paramIndex++}`);
            queryParams.push(parseInt(category));
        }
        const whereClause = `WHERE ${conditions.join(' AND ')}`;
        const countQuery = `SELECT COUNT(*) FROM summary ${whereClause}`;
        const countPromise = client.query(countQuery, queryParams);
        const contentQuery = `
            SELECT id, display_id as "displayId", c_id as "category", name, updated_time as "createdTime", watched, liked
            FROM summary
            ${whereClause}
            ORDER BY updated_time DESC
            LIMIT $${paramIndex++} OFFSET $${paramIndex++}
        `;
        const contentPromise = client.query(contentQuery, [...queryParams, size, page * size]);
        const [countResult, contentResult] = await Promise.all([countPromise, contentPromise]);
        const totalElements = parseInt(countResult.rows[0].count);
        const summariesOnPage = contentResult.rows;
        
        if (summariesOnPage.length === 0) {
            const responseDto = {
                totalPages: 0,
                totalElements: 0,
                currentPage: page,
                isFirst: true,
                isLast: true,
                content: [],
            };
            return jsonResponse(responseDto);
        }
        
        const summaryIds = summariesOnPage.map(s => s.id);
        
        // 이미지와 포인트 분포를 병렬로 가져오기
        const [imageMap, pointMap] = await Promise.all([
            getRepresentativeImages(client, summaryIds),
            getPointDistributions(client, summaryIds)
        ]);
        
        const content = summariesOnPage.map(summary => {
            const imageData = imageMap.get(summary.id) || { imageUrl: '', mediaId: 0 };
            const pointDistribution = pointMap.get(summary.id) || [0, 0, 0, 0, 0];
            
            return {
                displayId: summary.displayId,
                category: summary.category,
                name: summary.name,
                createdTime: summary.createdTime,
                watched: summary.watched,
                liked: summary.liked,
                image: imageData.imageUrl,
                mediaId: imageData.mediaId,
                points: pointDistribution // [point0개수, point1개수, point2개수, point3개수, point4개수]
            };
        });
        const responseDto = {
            totalPages: Math.ceil(totalElements / size),
            totalElements: totalElements,
            currentPage: page,
            isFirst: page === 0,
            isLast: page >= Math.ceil(totalElements / size) - 1,
            content: content,
        };
        return jsonResponse(responseDto);
    } catch (error) {
        console.error('Recent Articles Error:', error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// --- API 1: 게시글 상세 조회 (파라미터가 있는 라우트를 마지막에 둡니다) ---
router.get('/:displayId', async (request: IRequest, env: Env) => {
    const displayId = request.params.displayId;
    if (!displayId) {
        return new Response('Invalid displayId', { status: 400 });
    }
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        await client.query('BEGIN');
        
        // 1. 서머리 기본 정보 조회
        const summaryQuery = `
            SELECT 
                s.id, s.display_id as "displayId", s.c_id as "category", s.name, s.updated_time as "createdTime", s.liked, s.watched, s.tags,
                sd.summary_conservative as "summaryConservative", sd.summary_moderate as "summaryModerate", sd.summary_progressive as "summaryProgressive"
            FROM summary s
            JOIN summary_description sd ON s.id = sd.s_id
            WHERE s.display_id = $1
        `;
        const { rows: summaryRows } = await client.query(summaryQuery, [displayId]);
        if (summaryRows.length === 0) {
            await client.query('ROLLBACK');
            return new Response(`Article not found`, { status: 404 });
        }
        const summary = summaryRows[0];
        
        // 2. 조회수 증가
        await client.query('UPDATE summary SET watched = watched + 1 WHERE id = $1', [summary.id]);
        
        // 3. 관련된 summary_topic 데이터 조회 (미디어 정보 포함)
        const topicQuery = `
            SELECT 
                mn.title,
                mn.url,
                mn.image_url as "imageUrl",
                m.name as "mediaName"
            FROM summary_topic st
            JOIN media_news mn ON st.n_id = mn.id
            JOIN media m ON mn.m_id = m.id
            WHERE st.s_id = $1
            ORDER BY mn.recent DESC
        `;
        const { rows: topicRows } = await client.query(topicQuery, [summary.id]);
        
        // 4. 대표 이미지 선택 (이미지가 있는 것 중에서 랜덤)
        const imageQuery = `
            SELECT mn.image_url as "imageUrl", mn.m_id as "mediaId"
            FROM summary_topic st
            JOIN media_news mn ON st.n_id = mn.id
            WHERE s_id = $1 AND mn.image_url IS NOT NULL AND mn.image_url != ''
        `;
        const { rows: imageRows } = await client.query(imageQuery, [summary.id]);
        
        // 5. 포인트 분포 계산
        const pointMap = await getPointDistributions(client, [summary.id]);
        const pointDistribution = pointMap.get(summary.id) || [0, 0, 0, 0, 0];
        
        await client.query('COMMIT');
        
        let representativeImage = '';
        let representativeMediaId = 0;
        if (imageRows.length > 0) {
            const randomIndex = Math.floor(Math.random() * imageRows.length);
            representativeImage = imageRows[randomIndex].imageUrl;
            representativeMediaId = imageRows[randomIndex].mediaId;
        }
        
        const responseDto = { 
            ...summary, 
            image: representativeImage,
            mediaId: representativeMediaId,
            watched: summary.watched + 1,
            points: pointDistribution,
            tags: summary.tags || [],
            topics: topicRows.length > 0 ? topicRows : []
        };
        delete responseDto.id;
        return jsonResponse(responseDto);
    } catch (error) {
        console.error('Detail Error:', error);
        if (client) await client.query('ROLLBACK').catch(console.error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// 최종 export
export default router;