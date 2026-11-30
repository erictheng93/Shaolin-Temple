import type { GameplayModule } from '../types'
import { badmintonModule } from './badminton'
import { basketballModule } from './basketball'
import { dodgeballModule } from './dodgeball'
import { footballModule } from './football'
import { jumpModule } from './jump'
import { worshipModule } from './worship'

/** 啟用的玩法模組。 */
export const gameplayModules: GameplayModule[] = [worshipModule, jumpModule, footballModule, badmintonModule, basketballModule, dodgeballModule]
