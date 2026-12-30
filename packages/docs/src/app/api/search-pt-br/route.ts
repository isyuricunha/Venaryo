import { searchIndex } from '@/lib/search-index';
export const revalidate = false;
export const { staticGET: GET } = searchIndex('pt-br');
