import { manualFeed } from '@/lib/server/manual-feed';

export const dynamic = 'force-dynamic';
export const GET = (request: Request) => manualFeed(request, 'chapters');
