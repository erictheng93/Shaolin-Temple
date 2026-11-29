import type { GameplayModule } from '../types'
import { jumpModule } from './jump'
import { worshipModule } from './worship'

/** 啟用的玩法模組。 */
export const gameplayModules: GameplayModule[] = [worshipModule, jumpModule]
