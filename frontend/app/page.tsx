import { BeforeYouAdd } from '@/components/landing/before-you-add';
import { Hero } from '@/components/landing/hero';
import { Places } from '@/components/landing/places';
import { Problem } from '@/components/landing/problem';
import { SmallMap } from '@/components/landing/small-map';
import { Story } from '@/components/landing/story';

export default function Landing() {
  return (
    <>
      <Hero />
      <Problem />
      <Story />
      <SmallMap />
      <Places />
      <BeforeYouAdd />
    </>
  );
}
