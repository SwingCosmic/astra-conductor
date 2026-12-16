import {
  graphModelOperations,
  graphModelEventChannel,
  prepareChatOperation,
  nativeChatOperation,
  nativeModelsOperation,
  type IGraphAgentService,
} from "@astra-conductor/contract/graph-agent";
import { defineServiceSlice, ServiceClientBase } from "@astra-conductor/shared-ui/services";

export const withGraphModels = defineServiceSlice(
  [
    "listChatCandidates",
    "listModels",
    "readModelDetail",
    "matchOpenRouter",
    "readEndpointSelection",
    "saveEndpointSelection",
    "getSnapshot",
    "subscribe",
    "refreshCatalog",
    "editManualModel",
    "selectPreset",
    "editModelOverrides",
    "previewModelDraft",
    "previewRequest",
    "prepareChat",
    "nativeChat",
    "nativeModels",
    "saveModelDraft",
    "estimateModelCost",
    "changeModelPack",
  ],
  (Base: typeof ServiceClientBase) =>
    class GraphModelsSlice extends Base {
      listChatCandidates: IGraphAgentService["listChatCandidates"] = () =>
        this.transport.request(graphModelOperations.listChatCandidates, undefined);
      listModels: IGraphAgentService["listModels"] = (i) =>
        this.transport.request(graphModelOperations.listModels, i);
      readModelDetail: IGraphAgentService["readModelDetail"] = (i) =>
        this.transport.request(graphModelOperations.readModelDetail, i);
      matchOpenRouter: IGraphAgentService["matchOpenRouter"] = (i) =>
        this.transport.request(graphModelOperations.matchOpenRouter, i);
      readEndpointSelection: IGraphAgentService["readEndpointSelection"] = (i) =>
        this.transport.request(graphModelOperations.readEndpointSelection, i);
      saveEndpointSelection: IGraphAgentService["saveEndpointSelection"] = (i) =>
        this.transport.request(graphModelOperations.saveEndpointSelection, i);
      getSnapshot = () => this.transport.request(graphModelOperations.getSnapshot, undefined);
      subscribe: IGraphAgentService["subscribe"] = (listener) =>
        this.transport.subscribe(graphModelEventChannel, listener);
      refreshCatalog: IGraphAgentService["refreshCatalog"] = (input) =>
        this.transport.request(graphModelOperations.refreshCatalog, input);
      editManualModel: IGraphAgentService["editManualModel"] = (input) =>
        this.transport.request(graphModelOperations.editManualModel, input);
      selectPreset: IGraphAgentService["selectPreset"] = (input) =>
        this.transport.request(graphModelOperations.selectPreset, input);
      editModelOverrides: IGraphAgentService["editModelOverrides"] = (input) =>
        this.transport.request(graphModelOperations.editModelOverrides, input);
      previewModelDraft: IGraphAgentService["previewModelDraft"] = (input) =>
        this.transport.request(graphModelOperations.previewModelDraft, input);
      previewRequest: IGraphAgentService["previewRequest"] = (input) =>
        this.transport.request(graphModelOperations.previewRequest, input);
      prepareChat: IGraphAgentService["prepareChat"] = (input) =>
        this.transport.request(prepareChatOperation, input);
      saveModelDraft: IGraphAgentService["saveModelDraft"] = (i) =>
        this.transport.request(graphModelOperations.saveModelDraft, i);
      estimateModelCost: IGraphAgentService["estimateModelCost"] = (i) =>
        this.transport.request(graphModelOperations.estimateModelCost, i);
      changeModelPack: IGraphAgentService["changeModelPack"] = (i) =>
        this.transport.request(graphModelOperations.changeModelPack, i);
      nativeChat: IGraphAgentService["nativeChat"] = (input, signal) =>
        this.transport.requestRaw(nativeChatOperation, input, signal);
      nativeModels: IGraphAgentService["nativeModels"] = (input, signal) =>
        this.transport.requestRaw(nativeModelsOperation, input, signal);
    },
);
