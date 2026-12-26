import { toCodeMode, toToolkit } from "@rat-stack/capability";
import { implement } from "@rat-stack/capability/implement";

import {
  boxAddContract,
  boxAskContract,
  boxClaimContract,
  boxJudgeMorphContract,
  boxJudgeWeightsContract,
  boxMorphsContract,
  boxPutSkeletonContract,
  boxPutWeightsContract,
  boxWeightsContract,
  boxPutMeshContract,
  boxPutMorphContract,
  boxImportContract,
  boxNoteContract,
  boxShareSeamContract,
  boxWhoContract,
  boxBevelContract,
  boxCheckContract,
  boxCheckpointContract,
  boxCutContract,
  boxExtrudeContract,
  boxInsetContract,
  boxJoinContract,
  boxLookContract,
  boxMirrorContract,
  boxMoveContract,
  boxNameContract,
  boxOpenContract,
  boxPlaceContract,
  boxReferenceContract,
  boxRemoveContract,
  boxSaveContract,
  boxSeamContract,
  boxSelectContract,
  boxTidyContract,
  boxSlideContract,
  boxUndoContract,
} from "./contracts.js";
import { putMesh } from "./mesh.js";
import { judgeMorph, listMorphs, putMorph } from "./morphs.js";
import {
  addPrimitive,
  bevelEdges,
  checkModel,
  saveCheckpoint,
  cutLoops,
  extrudeParts,
  insetFaces,
  joinParts,
  lookAt,
  setMirror,
  moveParts,
  openModel,
  placePoints,
  loadReferences,
  removeParts,
  saveModel,
  selectParts,
  tidy,
  slideEdges,
  undoMoves,
} from "./moves.js";
import { name, seam } from "./seams.js";
import {
  askFor,
  claimRegion,
  importPart,
  pinNote,
  shareSeam,
  who,
} from "./sharing.js";
import {
  judgeWeights,
  listWeights,
  putSkeleton,
  putWeights,
} from "./weights.js";

export {
  boxAddContract,
  boxAskContract,
  boxClaimContract,
  boxImportContract,
  boxNoteContract,
  boxShareSeamContract,
  boxWhoContract,
  boxBevelContract,
  boxCheckContract,
  boxCheckpointContract,
  boxCutContract,
  boxExtrudeContract,
  boxInsetContract,
  boxJoinContract,
  boxLookContract,
  boxMirrorContract,
  boxMoveContract,
  boxNameContract,
  boxOpenContract,
  boxPlaceContract,
  boxReferenceContract,
  boxRemoveContract,
  boxSaveContract,
  boxSeamContract,
  boxSelectContract,
  boxTidyContract,
  boxSlideContract,
  boxUndoContract,
  MoveReply,
  Picture,
} from "./contracts.js";

export { ModelEngine } from "./engine.js";

export { BenchFiles, benchFilesLayer, FolderConfig } from "./files.js";

export { BoxFailure } from "./failures.js";

export { Workbench } from "./workbench.js";

export const boxCapabilities = [
  implement(boxOpenContract, openModel),
  implement(boxReferenceContract, loadReferences),
  implement(boxLookContract, lookAt),
  implement(boxCheckContract, checkModel),
  implement(boxSelectContract, selectParts),
  implement(boxAddContract, addPrimitive),
  implement(boxMoveContract, moveParts),
  implement(boxPlaceContract, placePoints),
  implement(boxTidyContract, tidy),
  implement(boxExtrudeContract, extrudeParts),
  implement(boxInsetContract, insetFaces),
  implement(boxCutContract, cutLoops),
  implement(boxSlideContract, slideEdges),
  implement(boxBevelContract, bevelEdges),
  implement(boxJoinContract, joinParts),
  implement(boxRemoveContract, removeParts),
  implement(boxMirrorContract, setMirror),
  implement(boxNameContract, name),
  implement(boxSeamContract, seam),
  implement(boxCheckpointContract, saveCheckpoint),
  implement(boxUndoContract, undoMoves),
  implement(boxSaveContract, saveModel),
  implement(boxImportContract, importPart),
  implement(boxPutMeshContract, putMesh),
  implement(boxPutMorphContract, putMorph),
  implement(boxPutSkeletonContract, putSkeleton),
  implement(boxPutWeightsContract, putWeights),
  implement(boxWeightsContract, listWeights),
  implement(boxJudgeWeightsContract, judgeWeights),
  implement(boxMorphsContract, listMorphs),
  implement(boxJudgeMorphContract, judgeMorph),
  implement(boxWhoContract, who),
  implement(boxClaimContract, claimRegion),
  implement(boxAskContract, askFor),
  implement(boxShareSeamContract, shareSeam),
  implement(boxNoteContract, pinNote),
] as const;

export const boxTools = toToolkit(boxCapabilities);

export const boxCodeMode = toCodeMode(boxCapabilities);
