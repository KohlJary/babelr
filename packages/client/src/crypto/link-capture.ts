// SPDX-License-Identifier: MIT
// Side effect only, imported first by main.tsx (ES modules run in import order).
import { captureLinkKey } from './link';
import { capturePairLink } from './pairing';

captureLinkKey();
capturePairLink();
