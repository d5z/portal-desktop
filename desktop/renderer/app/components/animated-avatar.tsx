import { createElement } from 'react';
import './being-avatar.js';

export default function AnimatedAvatar({ loading }: { loading: boolean }) {
  return createElement('being-avatar', { loading });
}
