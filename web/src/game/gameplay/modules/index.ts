import type { GameplayModule } from '../types'
import { bearShakeModule } from './bearShake'
import { badmintonModule } from './badminton'
import { basketballModule } from './basketball'
import { dodgeballModule } from './dodgeball'
import { footballModule } from './football'
import { jumpModule } from './jump'
import { lightningModule } from './lightning'
import { wandererKickModule } from './wandererKick'
import { worshipModule } from './worship'

/** 啟用的玩法模組。 */
export const gameplayModules: GameplayModule[] = [worshipModule, jumpModule, bearShakeModule, wandererKickModule, footballModule, badmintonModule, basketballModule, dodgeballModule, lightningModule]
