import type { Metadata } from 'next';
import { Playground } from '@/components/playground/playground';

export const metadata: Metadata = {
  title: 'Try the playground',
  description: 'Look through the decisions of a made-up online shop, settle the ones that disagree, and check a plan against them.',
};

export default function Page() {
  return <Playground />;
}
